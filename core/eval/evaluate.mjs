import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnalyzerClient, DependencyIndex, SemanticReviewService, planDependencyReviews, planSemanticReviews } from "../dist/api.js";
import { GENERATED_TEST, unsuccessful } from "../dist/semantic/FollowUpInvestigation.js";
import { captureSemanticBaseline } from "../dist/semantic/SemanticEvidence.js";
import { methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";

/** Writes both versions of every case and parses them with the real analyzer: two runs in all, not two per case. */
export async function prepare(cases) {
    const folder = await mkdtemp(path.join(tmpdir(), "devrecall-eval-"));
    const analyzer = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/", import.meta.url)));
    for (const version of ["before", "after"]) {
        for (const item of cases) {
            const root = path.join(folder, version, item.id);
            await mkdir(root, { recursive: true });
            const files = { ...item.files };
            for (const [name, from, to] of version === "after" ? item.edits : []) {
                const parts = files[name + ".java"]?.split(from) ?? [];
                if (parts.length !== 2) throw new Error(`${item.id}: "${from.slice(0, 60)}" must occur exactly once in ${name}.java.`);
                files[name + ".java"] = parts.join(to);
            }
            for (const [name, text] of Object.entries(files)) await writeFile(path.join(root, name), text);
        }
    }
    // One after the other: both runs compile into the same analyzer folder.
    const parsed = {};
    for (const version of ["before", "after"]) {
        const result = await analyzer.indexProject(path.join(folder, version));
        if (result.truncated) throw new Error("Too many case files for one analyzer run.");
        parsed[version] = result.sources;
    }
    return cases.map(item => {
        const roots = { before: path.join(folder, "before", item.id), after: path.join(folder, "after", item.id) };
        const sources = version => parsed[version].filter(source => source.filePath.startsWith(roots[version] + path.sep));
        // The recorded version lived at the same path; only its content was different.
        const old = sources("before").map(source => ({ ...source, filePath: path.join(roots.after, path.relative(roots.before, source.filePath)) }));
        return { item, root: roots.after, old, now: sources("after") };
    });
}

export function plan({ item, root, old, now }) {
    const [className, methodName] = item.at, name = className + ".java", file = path.join(root, name);
    const output = source => ({ analysis: { detections: [], deploymentContext: null, sourceFacts: source }, memory: { schemaVersion: 1, decisions: [] }, verificationResults: [] });
    const source = old.find(entry => entry.filePath === file);
    const method = source?.methods.find(entry => entry.methodName === methodName);
    if (!method) throw new Error(`${item.id}: ${className}#${methodName} was not found.`);
    const recorded = new DependencyIndex(root, old);
    const decision = { id: "DEC-" + item.id, category: "business-rule", title: item.requirement, reason: item.requirement, requirement: item.requirement,
        source: { file: name, symbol: method.symbol, fingerprint: methodFingerprint(method), patternId: "AI_DISCOVERED_CONCERN" },
        condition: null, consequence: "The rule no longer holds.", status: "accepted",
        semanticBaseline: captureSemanticBaseline(output(source).analysis, file, method.symbol),
        dependencies: recorded.capture(name, method.symbol).concat(recorded.captureConstants(name, method.symbol)) };
    const index = new DependencyIndex(root, now);
    // Every edited file is "saved", as it would be in the editor.
    const jobs = [...new Set(item.edits.map(([edited]) => edited))].flatMap(edited => {
        const changed = now.find(entry => entry.filePath === path.join(root, edited + ".java"));
        const saved = { ...output(changed), memory: { schemaVersion: 1, decisions: [decision] } };
        return [...planSemanticReviews(saved, root, changed.filePath).jobs, ...planDependencyReviews(saved, index, changed.filePath).jobs];
    });
    return { jobs, index, decision };
}

const RANK = ["POTENTIAL_CONFLICT", "NEEDS_REVIEW", "FAILED", "UNKNOWN", "NO_CONFLICT_OBSERVED"];

export async function runCase(prepared, provider, { writeCode = false, withoutCode = false, onStep = () => {} } = {}) {
    const { jobs, index } = plan(prepared), results = [];
    let calls = 0;
    const counted = { generate: (...args) => { calls++; return provider.generate(...args); } };
    const service = new SemanticReviewService(counted, { index, isCurrent: async () => true, isFresh: async () => true, requireAnalysis: writeCode, withoutAnalysis: withoutCode, onStep });
    for (const job of jobs) {
        for await (const { result, failure } of service.reviewWithRecovery([job])) results.push(result ?? { status: "FAILED", explanation: failure, evidence: [] });
    }
    const label = result => result.needsReview ? "NEEDS_REVIEW" : result.status;
    // As in the editor, the most serious of several reviews is what the developer sees.
    const [worst] = [...results].sort((a, b) => RANK.indexOf(label(a)) - RANK.indexOf(label(b)));
    const status = worst ? label(worst) : "NOT_REVIEWED";
    const steps = results.flatMap(result => result.followUp ?? []), written = steps.filter(step => step.check?.kind === "code" || step.check?.kind === "rule");
    const worked = written.filter(step => !unsuccessful(step));
    return { id: prepared.item.id, set: prepared.item.set, kind: prepared.item.kind, expect: prepared.item.expect, evidence: prepared.item.evidence, status, verdict: verdict(prepared.item.expect, status),
        generatedCode: !written.length ? "none" : !worked.length ? "no result" : results.some(result => result.evidence?.some(fact => fact.kind === "analysis" || fact.text.startsWith(GENERATED_TEST) || /\((?:rule broken|rule holds)\)$/.test(fact.text))) ? "used" : "found something",
        functions: written.length, working: worked.length, calls, change: worst?.change, explanation: worst?.explanation ?? "The change did not lead to a review.", results };
}

export function verdict(expect, status) {
    if (status === "FAILED" || status === "NOT_REVIEWED") return "no answer";
    const warned = status === "POTENTIAL_CONFLICT" || status === "NEEDS_REVIEW";
    if (expect === "conflict") return status === "POTENTIAL_CONFLICT" ? "correct" : warned ? "flagged, not confirmed" : "MISSED";
    return warned ? "FALSE WARNING" : status === "NO_CONFLICT_OBSERVED" ? "correct" : "quiet, not decided";
}

export function summarize(rows) {
    const count = (list, value) => list.filter(row => row.verdict === value).length;
    return ["tune", "held-out", "changed-value", "needs-code"].flatMap(set => {
        const own = rows.filter(row => row.set === set), broken = own.filter(row => row.expect === "conflict"), fine = own.filter(row => row.expect !== "conflict");
        if (!own.length) return [];
        const code = own.filter(row => row.functions), functions = own.reduce((sum, row) => sum + row.functions, 0), working = own.reduce((sum, row) => sum + row.working, 0);
        return [`${set}:`,
            ...(broken.length ? [`  broken rules:     ${count(broken, "correct")} of ${broken.length} reported as conflicts, ${count(broken, "flagged, not confirmed")} flagged, ${count(broken, "MISSED")} missed`] : []),
            ...(fine.length ? [`  harmless changes: ${count(fine, "correct") + count(fine, "quiet, not decided")} of ${fine.length} without a warning, ${count(fine, "FALSE WARNING")} false warnings`] : []),
            ...(count(own, "no answer") ? [`  no answer:        ${count(own, "no answer")}`] : []),
            `  generated code:   written in ${code.length} of ${own.length} cases, ${working} of ${functions} rules and functions gave a result, used in ${own.filter(row => row.generatedCode === "used").length} verdicts`];
    });
}

const right = row => row.verdict === "correct" || row.verdict === "quiet, not decided";

/** The same cases with and without generated functions. Everything else, DevRecall's own checks included, is equal. */
export function compareRuns(without, withCode) {
    const pairs = without.map((row, i) => [row, withCode[i]]).filter(([, other]) => other);
    const ids = test => pairs.filter(([a, b]) => test(right(a), right(b))).map(([a]) => a.id);
    const line = (label, list) => `  ${label.padEnd(34)}${list.length}${list.length ? "  (" + list.join(", ") + ")" : ""}`;
    return ["with generated code, compared with the same cases without it:",
        line("right only with generated code:", ids((a, b) => !a && b)), line("right only without it:", ids((a, b) => a && !b)),
        line("right both times:", ids((a, b) => a && b)), line("wrong both times:", ids((a, b) => !a && !b))];
}
