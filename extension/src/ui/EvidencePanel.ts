import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { NewIntent, SemanticReviewJob, SemanticReviewResult } from "core" with { "resolution-mode": "import" };

const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** Escaped text in which names from the code stand out. */
const rich = (text: string) => text.split(/(`[^`]+`|[\w$]+(?:[.#][\w$]+)+(?:\([^)]*\))?)/).map((part, i) => i % 2 ? `<code>${escape(part.replace(/`/g, ""))}</code>` : escape(part)).join("");
const shortName = (symbol: string) => symbol.replace(/\(.*$/, "").replace(/^.*\.(?=[\w$]+#)/, "");

/** "Example with a = 1: the recorded version calls x, then y, the current version calls y (calls changed)" */
function example(result: SemanticReviewResult): { inputs: string; before: string[]; now: string[] } | undefined {
    for (const text of [...(result.followUp ?? []).map(step => step.outcome), result.change ?? "", ...result.evidence.map(fact => fact.text)]) {
        const match = /\bwith (.+?): the recorded version (.+?)[;,] the current version (.+?)\.? \([\w ]+\)/i.exec(text.replace(/\b(?:\w+\.)*?(\w+)\.ANOTHER_VALUE\b/g, "another $1"));
        const steps = (part: string) => part.replace(/^calls /, "").split(", then ");
        if (match) { return { inputs: match[1], before: steps(match[2]), now: steps(match[3]) }; }
    }
    return undefined;
}

/** What changed in one line, also for the message at the bottom right. */
export const headline = (job: SemanticReviewJob, result: SemanticReviewResult): string =>
    shortName(job.relatedContext?.changedSymbol ?? job.decision.source.symbol) + " " + (result.headline ?? "changed");

/** A page in the colors of the editor. Every button sends its id. */
const page = (kind: string, body: string, nonce: string) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>DevRecall</title>
<style nonce="${nonce}">
body { font-size: 16px; line-height: 1.55; max-width: 760px; margin: 0 auto; padding: 28px 24px; color: var(--vscode-foreground); --bad: var(--vscode-charts-red, #f14c4c); --good: var(--vscode-charts-green, #89d185); --mark: var(--vscode-charts-red, #f14c4c); }
body.check { --mark: var(--vscode-charts-yellow, #cca700); }
h1 { font-size: 27px; line-height: 1.35; margin: 0 0 28px; text-decoration: underline; text-decoration-color: var(--mark); text-decoration-thickness: 3px; text-underline-offset: 7px; }
.sign { color: var(--mark); }
p { margin: 0 0 20px; }
b { color: var(--vscode-textLink-foreground); }
.quiet { color: var(--vscode-descriptionForeground); }
code, del { font-family: var(--vscode-editor-font-family, monospace); font-size: .92em; line-height: 1.9; color: inherit; background: var(--vscode-textCodeBlock-background); padding: 2px 6px; border-radius: 4px; overflow-wrap: anywhere; }
h1 code { background: none; padding: 0; font-size: 1em; line-height: inherit; }
.before { color: var(--good); font-weight: 700; }
.now, del { color: var(--bad); font-weight: 700; }
button { font: inherit; font-weight: 600; margin: 8px 10px 20px 0; padding: 7px 20px; border: 0; border-radius: 5px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
#change, #close, #none { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
.intent { border: 1px solid var(--vscode-widget-border, #555); border-left: 4px solid var(--vscode-textLink-foreground); border-radius: 6px; padding: 16px 20px 4px; margin: 0 0 18px; }
.intent h2 { font-size: 20px; line-height: 1.35; margin: 0 0 10px; }
.intent p { margin: 0 0 8px; }
.plain { text-decoration-color: var(--vscode-textLink-foreground); }
</style></head>
<body class="${kind}">
${body}
<script nonce="${nonce}">const api = acquireVsCodeApi(); for (const button of document.querySelectorAll("button")) { button.addEventListener("click", () => api.postMessage(button.id)); }</script>
</body></html>`;

export function evidenceHtml(job: SemanticReviewJob, result: SemanticReviewResult, nonce: string): string {
    const conflict = result.status === "POTENTIAL_CONFLICT", shown = example(result);
    const [, decided, reason] = /^(.*?)(?:\s*Reason:\s*(.*))?$/s.exec(job.decision.requirement ?? job.decision.reason)!;
    // Green is what it did before, red is what is lost or new now. A lost step stays visible, struck through.
    const flow = (steps: string[], other: string[], mark: string, lost: string[] = []) => [...lost.map(step => `<del>${escape(step)}</del>`), ...steps.map(step => `<code class="${other.includes(step) ? "" : mark}">${escape(step)}</code>`)].join(" <span class=\"quiet\">→</span> ");
    return page(conflict ? "conflict" : "check", `<h1><span class="sign">⚠</span> ${rich(headline(job, result))}</h1>
<p><b>Your decision:</b> ${rich(decided)}${reason ? `<br><span class="quiet">${rich(reason)}</span>` : ""}</p>
${shown ? `<p><b>Before:</b> ${flow(shown.before, shown.now, "before")}<br><b>Now:</b> ${flow(shown.now, shown.before, "now", shown.before.filter(step => !shown.now.includes(step)))}<br>
<span class="quiet">Example: ${escape(shown.inputs)}</span></p>` : ""}
<p><b>Why it matters:</b> ${rich(result.consequence ?? job.decision.consequence)}</p>
${job.alsoAffects?.length ? `<p><b>Also affected:</b> ${job.alsoAffects.map(rich).join("<br>")}</p>` : ""}
<button id="fix">Fix the code</button><button id="change">Change the decision</button><button id="close">Close</button>
<p class="quiet">${conflict ? "Assessed by the local model. It can be wrong." : "DevRecall could not rule out a conflict. Your decision may still hold."}</p>
`, nonce);
}

/** The proposed intents in full. In a list of VS Code the ends of the lines would be cut off. */
export function intentsHtml(job: SemanticReviewJob, intents: NewIntent[], nonce: string): string {
    return page("conflict", `<h1 class="plain">What applies from now on?</h1>
<p><b>Replaces:</b> ${rich(job.decision.requirement ?? job.decision.reason)}</p>
${intents.map((intent, i) => `<div class="intent"><h2>${escape(intent.label)}</h2>
<p>${rich(intent.reason)}</p>
<p><b>Rule:</b> ${rich(intent.rule)}</p>
<button id="pick${i}">Choose this</button></div>`).join("\n")}
<button id="none">None of these</button><p class="quiet">Saves nothing. The warning stays open.</p>
`, nonce);
}

let panel: vscode.WebviewPanel | undefined, shownDecision: string | undefined, onButton: (id: string) => unknown = () => {}, onLeave: () => unknown = () => {};

/** One tab for everything about a warning: it scrolls, and it closes like any other tab. */
function show(decisionId: string, html: (nonce: string) => string, button: typeof onButton, leave: typeof onLeave = () => {}): void {
    // What was shown until now is no longer answered.
    onLeave();
    if (!panel) {
        panel = vscode.window.createWebviewPanel("devrecall.evidence", "DevRecall review", vscode.ViewColumn.Beside, { enableScripts: true, localResourceRoots: [] });
        panel.onDidDispose(() => { panel = undefined; onLeave(); });
        panel.webview.onDidReceiveMessage((id: string) => { void onButton(id); });
    }
    [shownDecision, onButton, onLeave] = [decisionId, button, leave];
    panel.webview.html = html(randomBytes(16).toString("hex"));
    panel.reveal();
}

export function showEvidence(job: SemanticReviewJob, result: SemanticReviewResult, choices: { fix: () => unknown; change: () => unknown }): void {
    show(job.decision.id, nonce => evidenceHtml(job, result, nonce), id => id === "fix" ? choices.fix() : id === "change" ? choices.change() : panel?.dispose());
}

/** The selected intent; undefined for "None of these" and when the tab is closed or shows something else. */
export function pickIntent(job: SemanticReviewJob, intents: NewIntent[]): Promise<NewIntent | undefined> {
    return new Promise(resolve => show(job.decision.id, nonce => intentsHtml(job, intents, nonce), id => id === "none" ? panel?.dispose() : resolve(intents[Number(id.slice(4))]), () => resolve(undefined)));
}

/** Closes the tab when it shows this decision, because it is settled. */
export function closeEvidence(decisionId: string): void {
    if (shownDecision === decisionId) { panel?.dispose(); }
}
