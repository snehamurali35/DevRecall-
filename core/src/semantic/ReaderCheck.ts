import type { MethodEntry } from "../dependencies/DependencyIndex.js";
import { dataKeyFromFact } from "./BusinessFacts.js";
import { semanticFacts, type SemanticReviewJob } from "./SemanticEvidence.js";

/** What a changed value means for one guarded call in a method that reads it. */
export interface ReaderEffect { text: string; effect: "stops" | "starts" | "same" }

const CONSTANT = String.raw`(?:[\w$]+\.)*[A-Z][A-Z0-9_]*|true|false|"[^"]*"`;
const constant = (text: string): string | undefined =>
    new RegExp(`^(?:${CONSTANT})$`).test(text) && !/REDACTED/.test(text) ? text : undefined;

/** Only a written constant can be compared; a variable's value is unknown. */
function writtenValue(facts: string[], key: string): string | undefined {
    const writes = facts.filter(fact => fact.startsWith("Data access: WRITE ") && dataKeyFromFact(fact) === key);
    if (writes.length !== 1) return undefined;
    const expression = writes[0].replace(/^.*?\) · /, "").replace(/ \[inside .*$/, "");
    return constant((/^[\w$.]+\.set[\w$]+\((.+)\)$/.exec(expression) ?? /^[\w$.]+ = (.+)$/.exec(expression))?.[1] ?? "");
}

/** Different names on different types may still be equal, so only names with the same qualifier are compared. */
function sameConstant(a: string, b: string): boolean | undefined {
    if (a === b) return true;
    // Two texts can be told apart; whether a text equals a named constant is unknown.
    if (a[0] === '"' || b[0] === '"') return a[0] === b[0] ? false : undefined;
    const split = (text: string) => { const at = text.lastIndexOf("."); return [text.slice(0, Math.max(at, 0)), text.slice(at + 1)]; };
    const [ownerA, nameA] = split(a), [ownerB, nameB] = split(b);
    return ownerA === ownerB || !ownerA || !ownerB ? nameA === nameB : undefined;
}

/** Truth of one comparison of the property when it holds `value`; undefined when it is anything else. */
function comparison(condition: string, property: string, value: string): boolean | undefined {
    const name = property.replace(/\$/g, "\\$&"), upper = name[0].toUpperCase() + name.slice(1);
    const read = String.raw`[\w$]+\.(?:(?:get|is)${upper}\(\)|${name})`;
    const bare = new RegExp(`^(!?)${read}$`).exec(condition);
    if (bare) return value === "true" ? !bare[1] : value === "false" ? Boolean(bare[1]) : undefined;
    const compared = new RegExp(`^${read} (==|!=) (${CONSTANT})$`).exec(condition);
    const flipped = compared ? null : new RegExp(`^(${CONSTANT}) (==|!=) ${read}$`).exec(condition);
    const equals = new RegExp(`^(!?)(?:${read}\\.equals\\((${CONSTANT})\\)|(${CONSTANT})\\.equals\\(${read}\\))$`).exec(condition);
    const other = constant(compared?.[2] ?? flipped?.[1] ?? equals?.[2] ?? equals?.[3] ?? "");
    const same = other === undefined ? undefined : sameConstant(value, other);
    return same === undefined ? undefined : (compared?.[1] ?? flipped?.[2]) === "!=" || equals?.[1] === "!" ? !same : same;
}

/** Can a call inside these conditions run? Anything not about the property is left open, not assumed. */
function canRun(guards: string[], property: string, value: string): boolean | undefined {
    let decided: boolean | undefined;
    for (const guard of guards) {
        const m = /^(if|else) (.+)$/.exec(guard);
        if (!m) continue;
        const parts = m[1] === "if" && !/[|?]/.test(m[2]) ? m[2].split(" && ") : [m[2]];
        for (const part of parts) {
            const truth = comparison(part, property, value);
            if (truth === undefined) continue;
            if (truth === (m[1] === "else")) return false;
            decided = true;
        }
    }
    return decided;
}

/**
 * Applies the recorded and the current value to the conditions in methods that read the property.
 * Lexical like the other checks: it compares constants, it does not follow the object.
 */
export function readerEffects(job: SemanticReviewJob, readers: MethodEntry[]): ReaderEffect[] {
    const texts = (kind: "added" | "removed") => job.evidence.filter(fact => fact.kind === kind).map(fact => fact.text);
    const added = texts("added"), removed = texts("removed"), out: ReaderEffect[] = [];
    for (const key of new Set(added.flatMap(fact => dataKeyFromFact(fact) ?? []))) {
        const before = writtenValue(removed, key), after = writtenValue(added, key), property = key.split("#")[1];
        if (!before || !after || sameConstant(before, after) !== false) continue;
        for (const { file, method } of readers) {
            if (!method.dataAccesses?.some(access => access.key === key && access.mode === "READ")) continue;
            for (const fact of semanticFacts(method)) {
                const m = /^Business: Invocation: (.+?) \[inside (.+)\]$/.exec(fact);
                if (!m) continue;
                const guards = m[2].split(" > "), was = canRun(guards, property, before), is = canRun(guards, property, after);
                if (was === undefined || is === undefined) continue;
                const effect = was === is ? "same" : is ? "starts" : "stops";
                const where = `${file} · ${method.symbol} · ${m[1]} is guarded by ${guards.filter(g => g !== "loop").join(" and ")}: `;
                // Only this code's current condition is known. It may have changed together with the value, so "the recorded value
                // did not run here" would describe a combination that never existed.
                out.push({ effect, text: where + (effect === "starts" ? `the value written now, ${after}, passes this condition, so it can run (works with the current code)`
                    : effect === "stops" ? `the value written now, ${after}, does not pass this condition, so it does not run; the recorded value ${before} would (stops running)`
                    : `the recorded value ${before} and the value written now, ${after}, are treated the same: it ${is ? "can run" : "does not run"} with both`) });
            }
        }
    }
    return out.sort((a, b) => Number(a.effect === "same") - Number(b.effect === "same")).slice(0, 3);
}
