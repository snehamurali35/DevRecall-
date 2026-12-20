import type { SemanticEvidence } from "./SemanticEvidence.js";
import { CONTEXT_COMPLETE } from "./ControlContext.js";

/** Intent-relevant operation names: whole dotted identifiers only. */
export function intentOperations(intent: string): string[] {
    return [...new Set(intent.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+/g) ?? [])];
}

export function mentionsOperation(text: string, op: string): boolean {
    const escaped = op.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(^|[^\\w$.])" + escaped + "(?=$|[^\\w$.]|\\.(?:$|\\s))").test(text);
}

const COUNT = /^Call occurrences: ([\w$]+(?:\.[\w$]+)*) = (\d+)$/;
const CONTEXT = /^Call context: (.+?) · (.+)$/;
const LEXICAL = /^Lexical call \d+: (.+)$/;
const REFERENCE_COUNT = /^Function reference occurrences: ([A-Za-z_$][\w$]*) = (\d+)$/;
const TOTAL = /^Total observed call occurrences: (\d+)$/;

function counts(facts: string[]) {
    const out = new Map<string, number>();
    for (const f of facts) { const m = COUNT.exec(f); if (m) out.set(m[1], Number(m[2])); }
    return out;
}

function countCoverage(facts: string[], values: Map<string, number>): boolean {
    const total = facts.map(f => TOTAL.exec(f)).find(Boolean);
    return Boolean(total && Number(total[1]) === [...values.values()].reduce((a,b) => a+b,0));
}

function contexts(facts: string[]) {
    const out = new Map<string, Set<string>>();
    for (const f of facts) {
        const m = CONTEXT.exec(f);
        // Preserve multiplicity (×N): same set of guards with a changed
        // number of call sites is still a structural difference.
        if (m) out.set(m[1], (out.get(m[1]) ?? new Set()).add(m[2]));
    }
    return out;
}

function firstOrder(facts: string[]) {
    const order: string[] = [];
    for (const f of facts) { const m = LEXICAL.exec(f); if (m && !order.includes(m[1])) order.push(m[1]); }
    return order;
}

/** Redacted, observed before/after facts, not execution guarantees. */
export function deltaFacts(baseline: string[], current: string[], intent: string, limit = 8): string[] {
    const ops = intentOperations(intent);
    const deltas: string[] = [];
    const before = counts(baseline), after = counts(current);
    // A reference count is emitted explicitly from the complete lexical call list.
    // Never infer a count of zero from an older snapshot with no reference count.
    const oldReference = baseline.map(f => REFERENCE_COUNT.exec(f)).find(Boolean);
    const newReference = current.map(f => REFERENCE_COUNT.exec(f)).find(Boolean);
    if (oldReference && newReference && oldReference[1] === newReference[1] && oldReference[2] !== newReference[2]) {
        deltas.push("Function reference occurrences changed: " + oldReference[1] + " " +
            oldReference[2] + " → " + newReference[2]);
    }
    const beforeComplete = countCoverage(baseline,before), afterComplete = countCoverage(current,after);
    for (const op of new Set([...before.keys(), ...after.keys()])) {
        // A missing bounded fact is not a zero count, unless the aggregate
        // total demonstrates that all lexical call counts were represented.
        if ((!before.has(op) && !beforeComplete) || (!after.has(op) && !afterComplete)) continue;
        const a = before.get(op) ?? 0, b = after.get(op) ?? 0;
        if (a !== b) deltas.push(`Call count changed: ${op} ${a} → ${b}`);
    }
    if (baseline.includes(CONTEXT_COMPLETE) && current.includes(CONTEXT_COMPLETE)) {
        const cb = contexts(baseline), ca = contexts(current);
        for (const op of new Set([...cb.keys(), ...ca.keys()])) {
            if (!cb.has(op) || !ca.has(op)) continue;
            const x = [...cb.get(op)!].sort().join(" | ");
            const y = [...ca.get(op)!].sort().join(" | ");
            if (x !== y) deltas.push(`Call context changed: ${op}: ${x} → ${y}`);
        }
    }
    const ob = firstOrder(baseline), oa = firstOrder(current);
    const shared = ob.filter(op => oa.includes(op));
    const reordered = oa.filter(x => shared.includes(x));
    // Only first *observed textual* occurrence, not an execution sequence.
    if (!shared.every((op, i) => op === reordered[i])) {
        deltas.push(`Lexical first-call order changed: ${shared.join(", ")} → ${reordered.join(", ")}`);
    }
    // Do not truncate an apparent change halfway through its evidence.
    return deltas.filter(text => text.length <= 240).map((text, i) => ({
        text, i, hit: ops.some(op => mentionsOperation(text,op)) ? 0 : 1
    })).sort((x, y) => x.hit - y.hit || x.i - y.i).slice(0, limit).map(item => item.text);
}

export function toDeltaEvidence(texts: string[]): SemanticEvidence[] {
    return texts.map((text, i) => ({ id: "D" + (i + 1), kind: "delta" as const, text }));
}

/** Shared by direct and cross-file reviews. Older and incomplete snapshots
 * never treat newly available context or missing context as a code change. */
export function compareFacts(baseline: string[], current: string[], intent: string) {
    const comparableContext = baseline.includes(CONTEXT_COMPLETE) && current.includes(CONTEXT_COMPLETE);
    const comparable = (text: string) => !text.startsWith("Call context") ||
        (comparableContext && text.startsWith("Call context: "));
    const added = current.filter(text => !baseline.includes(text) && comparable(text));
    const removed = baseline.filter(text => !current.includes(text) && comparable(text));
    const delta = toDeltaEvidence(deltaFacts(baseline,current,intent));
    return {added,removed,delta,hasVisibleChange: added.length > 0 || removed.length > 0 || delta.length > 0};
}
