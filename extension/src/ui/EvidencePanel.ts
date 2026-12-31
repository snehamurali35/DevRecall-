import { randomBytes } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Decision, NewIntent, SemanticReviewJob, SemanticReviewResult } from "core" with { "resolution-mode": "import" };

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
#change, #close, #why, #none { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
.intent { border: 1px solid var(--vscode-widget-border, #555); border-left: 4px solid var(--vscode-textLink-foreground); border-radius: 6px; padding: 16px 20px 4px; margin: 0 0 18px; }
.intent h2 { font-size: 20px; line-height: 1.35; margin: 0 0 10px; }
.intent p { margin: 0 0 8px; }
.plain { text-decoration-color: var(--vscode-textLink-foreground); }
h3 { font-size: 18px; margin: 28px 0 8px; }
ul { list-style: none; margin: 0 0 20px; padding: 0; }
li { margin: 0 0 12px; padding-left: 28px; text-indent: -28px; }
li * { text-indent: 0; }
.tick { display: inline-block; width: 28px; color: var(--good); font-weight: 700; }
table { table-layout: fixed; font-size: 14px; border-collapse: collapse; margin: 0 0 20px; width: 100%; }
td, th { overflow-wrap: anywhere; text-align: left; vertical-align: top; padding: 7px 14px 7px 0; border-bottom: 1px solid var(--vscode-widget-border, #555); }
pre { font-family: var(--vscode-editor-font-family, monospace); font-size: 14px; line-height: 1.5; background: var(--vscode-textCodeBlock-background); padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
details { margin: 0 0 14px; }
summary { cursor: pointer; font-weight: 600; }
.good { color: var(--good); font-weight: 700; }
.bad { color: var(--bad); font-weight: 700; }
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
${result.readFromCode ? `<p><b>In the code:</b><br>${result.evidence.map(fact => `<span class="quiet">${fact.kind === "current" ? "Now" : "When you decided"}:</span> <code>${escape(fact.text)}</code>`).join("<br>")}</p>` : ""}
${job.alsoAffects?.length ? `<p><b>Also affected:</b> ${job.alsoAffects.map(rich).join("<br>")}</p>` : ""}
<button id="fix">Fix the code</button><button id="change">Change the decision</button><button id="why">See this decision</button><button id="close">Close</button>
<p class="quiet">${result.readFromCode ? "Read from the code. The local model was not asked." : conflict ? "Assessed by the local model. It can be wrong." : "DevRecall could not rule out a conflict. Your decision may still hold."}</p>
`, nonce);
}

const STATUS: Record<string, string> = { accepted: "In force", superseded: "Replaced by a later decision", dismissed: "Dismissed", unresolved: "Not decided yet", observed: "Read from the code, not confirmed" };

/** Everything that was saved with a decision: what applies, how it came about, the code it is about and what that code did. */
export function decisionHtml(decision: Decision, others: readonly Decision[], nonce: string): string {
    const { contract } = decision, [, decided, reason] = /^(.*?)(?:\s*Reason:\s*(.*))?$/s.exec(decision.requirement ?? decision.reason)!;
    const rule = (text: string) => rich(text.replace(/\s*Reason: .*$/s, "")), list = (items: string[]) => items.length ? `<ul>${items.join("")}</ul>` : "", block = (title: string, code?: string) => code ? `<details><summary>${title}</summary><pre>${escape(code)}</pre></details>` : "";
    const replaced = others.find(item => item.id === contract?.discovery.replaces), later = others.find(item => item.contract?.discovery.replaces === decision.id);
    const head = `<h1 class="plain">${rich(decided)}</h1>
${reason ? `<p><b>Why:</b> ${rich(reason)}</p>` : ""}
<p><b>If broken:</b> ${rich(decision.consequence)}</p>
<p class="quiet">${escape(STATUS[decision.status] ?? decision.status)}${contract ? `, decided on ${escape(contract.decidedAt.slice(0, 10))}` : ""}<br>${escape(decision.source.file)}</p>`;
    const links = `${replaced ? `<p><b>Replaced:</b> ${rule(replaced.requirement ?? replaced.reason)}</p>` : ""}${later ? `<p><b>Replaced by:</b> ${rule(later.requirement ?? later.reason)}</p>` : ""}`, buttons = `<button id="open">Open the code</button><button id="close">Close</button>`;
    if (!contract) {
        const seen = (decision.evidence ?? []).filter(text => text.startsWith("Evidence: ")).map(text => `<li>${rich(text.slice(10))}</li>`);
        // Saved with the question and the answers, before the code around a decision was kept as well.
        const context = decision.discoveryContext;
        return page("check", `${head}${links}${context ? `<h3>How it came up</h3>
<p><b>Question:</b> ${rich(context.question)}</p><p>${rich(context.explanation)}</p>
${list(context.alternatives.map(item => { const picked = item.label === context.selected.label; return `<li${picked ? "" : ` class="quiet"`}><span class="tick">${picked ? "✓" : ""}</span>${picked ? `<b>${escape(item.label)}</b>` : escape(item.label)}<br>${rule(item.requirement ?? item.reason)}</li>`; }))}` : ""}${seen.length ? `<details><summary>What the question was based on</summary>${list(seen)}</details>` : ""}
<p class="quiet">This decision was saved before DevRecall kept ${context ? "the code it is about" : "the question, the other answers and the code"}.</p>${buttons}`, nonce);
    }
    const { discovery, scope, baseline, implementation } = contract, short = (key: string) => key.replace(/^.*\.(?=\w+#)/, "").replace("#", ".");
    const answered = { satisfied: `<span class="good">Yes.</span>`, violated: `<span class="bad">No, not yet.</span>`, unknown: "Not known." }[baseline.assessment], told = discovery.behavior.some(row => row.happens !== undefined), changed = discovery.behavior.some(row => row.before !== undefined);
    return page("check", `${head}${links}
<p><b>Did the code do this then?</b> ${answered} ${rich(baseline.why)}</p>
<h3>How it came up</h3>
<p>${rich(discovery.concern)}</p>
<p><b>Question:</b> ${rich(discovery.question)}</p>
${list(discovery.alternatives.map(item => `<li${item.selected ? "" : ` class="quiet"`}><span class="tick">${item.selected ? "✓" : ""}</span>${item.selected ? `<b>${escape(item.label)}</b>` : escape(item.label)}<br>${item.outcome ? `${escape(item.outcome)}<br>` : ""}${rule(item.requirement)}${item.implementation ? `<br><span class="quiet">${item.implementation === "current" ? "What the code did when you were asked" : "What the code did before the change"}</span>` : ""}</li>`))}
<h3>The code it is about</h3>
${scope.resolved ? "" : `<p class="quiet">DevRecall is not certain which statement this is about. ${escape(scope.unresolved ?? "")}</p>`}
${list(scope.subjects.map(step => `<li><span class="tick">•</span><code>${escape(step.action)}</code>${step.when.length ? `<br>when ${step.when.map(part => `<code>${escape(part)}</code>`).join(" and ")}` : ""}${step.line ? `<br><span class="quiet">Line ${step.line} at that time</span>` : ""}</li>`))}
${scope.data.length ? `<p><b>Works with:</b> ${scope.data.map(key => `<code>${escape(short(key))}</code>`).join(" ")}</p>` : ""}
${scope.collectedIn?.length ? `<p class="quiet">Ends up in ${scope.collectedIn.map(text => `<code>${escape(text)}</code>`).join(", ")}, together with other decisions.</p>` : ""}
${scope.others.length ? `<details><summary>Not part of this decision</summary>${list(scope.others.map(text => `<li><span class="tick">•</span><code>${escape(text)}</code></li>`))}</details>` : ""}
${discovery.behavior.length ? `<h3>What the code did then</h3><table><tr><th>With</th>${told ? `<th>${escape(scope.subjects[0]!.action.slice(0, 80))}</th>` : ""}<th>Result</th>${changed ? "<th>Before the change</th>" : ""}</tr>
${discovery.behavior.map(row => `<tr><td>${escape(row.inputs)}</td>${told ? `<td>${row.happens === undefined ? "" : row.happens ? "Yes" : "No"}</td>` : ""}<td>${escape(row.result)}</td>${changed ? `<td>${escape(row.before ?? "")}</td>` : ""}</tr>`).join("\n")}</table>` : ""}
${block("The method as it was", implementation.method)}${block("The method before that change", implementation.earlier)}
${contract.links?.length ? `<details><summary>Code around it</summary>${list(contract.links.map(link => `<li><span class="tick">•</span><b>${link.role}</b> <code>${escape(shortName(link.symbol))}</code><br><span class="quiet">${escape(link.why)}</span></li>`))}</details>` : ""}
${discovery.evidence.length ? `<details><summary>What the question was based on</summary>${list(discovery.evidence.map(fact => `<li><span class="tick">•</span>${rich(fact.text)}${fact.symbol ? `<br><span class="quiet">${escape(shortName(fact.symbol))}</span>` : ""}</li>`))}</details>` : ""}
${discovery.investigation.length ? `<details><summary>What DevRecall looked into</summary>${list(discovery.investigation.map(step => `<li><span class="tick">•</span>${escape(step.question)}<br><span class="quiet">${step.inputs ? `With ${escape(Object.entries(step.inputs).map(([name, value]) => `${name} = ${value}`).join(", "))}: ` : ""}${escape(step.outcome)}</span>${step.code ? `<pre>${escape(step.code)}</pre>` : ""}</li>`))}</details>` : ""}
${buttons}`, nonce);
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

export function showEvidence(job: SemanticReviewJob, result: SemanticReviewResult, choices: { fix: () => unknown; change: () => unknown; why: () => unknown }): void {
    show(job.decision.id, nonce => evidenceHtml(job, result, nonce), id => id === "fix" ? choices.fix() : id === "change" ? choices.change() : id === "why" ? choices.why() : panel?.dispose());
}

/** The selected intent; undefined for "None of these" and when the tab is closed or shows something else. */
export function pickIntent(job: SemanticReviewJob, intents: NewIntent[]): Promise<NewIntent | undefined> {
    return new Promise(resolve => show(job.decision.id, nonce => intentsHtml(job, intents, nonce), id => id === "none" ? panel?.dispose() : resolve(intents[Number(id.slice(4))]), () => resolve(undefined)));
}

let decisionPanel: vscode.WebviewPanel | undefined, openCode: () => unknown = () => {};

/** A tab of its own, so that a warning stays open next to it. */
export function showDecision(decision: Decision, others: readonly Decision[], open: () => unknown): void {
    if (!decisionPanel) {
        decisionPanel = vscode.window.createWebviewPanel("devrecall.decision", "DevRecall decision", vscode.ViewColumn.Beside, { enableScripts: true, localResourceRoots: [] });
        decisionPanel.onDidDispose(() => { decisionPanel = undefined; });
        decisionPanel.webview.onDidReceiveMessage((id: string) => { void (id === "open" ? openCode() : decisionPanel?.dispose()); });
    }
    openCode = open;
    decisionPanel.webview.html = decisionHtml(decision, others, randomBytes(16).toString("hex"));
    decisionPanel.reveal();
}

/** Shows a decision by its id, with a button that goes to its code. */
export async function openDecision(root: string, id: string): Promise<void> {
    const { DecisionStore } = await import("core"), { decisions } = await new DecisionStore(root).load(), decision = decisions.find(item => item.id === id);
    if (!decision) { return; }
    showDecision(decision, decisions, async () => {
        const document = await vscode.workspace.openTextDocument(path.resolve(root, decision.source.file)), name = decision.source.symbol.replace(/\(.*$/, "").split("#").pop()!;
        // The lines may have moved since, so the method is looked for by its name.
        const at = [...document.getText().matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$&")}\\s*\\([^;{}]*\\{`, "g"))][0]?.index, position = document.positionAt(at ?? 0);
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(position, position) });
    });
}

/** Lets the developer pick a saved decision, those of the open file first. */
export async function chooseDecision(root: string, file?: string): Promise<void> {
    const { DecisionStore } = await import("core"), { decisions } = await new DecisionStore(root).load(), here = (decision: Decision) => file !== undefined && path.resolve(root, decision.source.file) === file;
    if (!decisions.length) { void vscode.window.showInformationMessage("DevRecall: No decisions are saved in this folder yet."); return; }
    const items = [...decisions].reverse().sort((a, b) => Number(here(b)) - Number(here(a)) || Number(b.status === "accepted") - Number(a.status === "accepted")).map(decision => ({
        label: (decision.contract?.intent.label ?? (decision.requirement ?? decision.reason).replace(/^[\w$.]+#\w+ (?=must\b)/, "")).slice(0, 90), description: shortName(decision.source.symbol) + (decision.status === "accepted" ? "" : ` (${(STATUS[decision.status] ?? decision.status).toLowerCase()})`),
        detail: decision.requirement ?? decision.reason, id: decision.id }));
    const picked = await vscode.window.showQuickPick(items, { title: "Saved decisions", placeHolder: "Pick one to see why it was made and which code it is about", matchOnDescription: true, matchOnDetail: true });
    if (picked) { await openDecision(root, picked.id); }
}

/** Closes the tab when it shows this decision, because it is settled. */
export function closeEvidence(decisionId: string): void {
    if (shownDecision === decisionId) { panel?.dispose(); }
}
