import type { SemanticEvidence } from "./SemanticEvidence.js";
import type { Decision } from "../models/Decision.js";
import { BUSINESS_COMPLETE, dataKeyFromFact } from "./BusinessFacts.js";
import { CONTEXT_COMPLETE } from "./ControlContext.js";
import { compareExpr, compareLogic, isLogicFact, parseExpr, withLogicFacts } from "./LogicModel.js";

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

/**
 * Older snapshots lack property access through loop and try variables. If the recorded statements
 * already contain the same expression, the access was there and only the analyzer is new.
 */
function newlyReported(fact: string, baseline: string[]): boolean {
    // Older decisions hold the first 16 calls only.
    if (/^Lexical call (?:1[7-9]|[2-9]\d): /.test(fact) && !baseline.some(f => f.startsWith("Lexical call 17: ")) && baseline.some(f => Number(/^Total observed call occurrences: (\d+)$/.exec(f)?.[1]) > 16)) return true;
    const expression = /^Data access: \S+ \S+ \(scoped-[^)]*\) · (.+?)(?: \[inside .*)?$/.exec(fact)?.[1];
    return expression !== undefined && !baseline.includes(fact) && !baseline.some(f => f.includes("(scoped-")) &&
        baseline.some(f => f.startsWith("Business: ") && f.includes(expression));
}

/** What a statement acts on, so its two versions can be recognised: the callee, the assigned name, or the keyword. */
function statementSlot(fact: string): string | undefined {
    const m = /^Business: ([^:]+): (.+)$/.exec(fact);
    if (!m) return undefined;
    const target = m[1] === "Invocation" ? /^([\w$.]+)\(/.exec(m[2])?.[1] : /^([\w$.]+) = /.exec(m[2])?.[1] ?? "";
    return target === undefined ? undefined : m[1] + " " + target;
}

/** Separate added and removed facts do not say which came first; a paired statement does. */
function changedStatements(baseline: string[], current: string[]): string[] {
    if (!baseline.includes(BUSINESS_COMPLETE) || !current.includes(BUSINESS_COMPLETE)) return [];
    const bySlot = (facts: string[], other: string[]) => {
        const out = new Map<string, string[]>();
        for (const f of facts) {
            const slot = other.includes(f) ? undefined : statementSlot(f);
            if (slot) out.set(slot, [...(out.get(slot) ?? []), f.replace(/^Business: [^:]+: /, "")]);
        }
        return out;
    };
    const old = bySlot(baseline, current), now = bySlot(current, baseline);
    return [...old].flatMap(([slot, was]) => {
        const is = now.get(slot);
        // Several candidates on either side cannot be paired without guessing.
        return was.length === 1 && is?.length === 1
            ? [`Statement changed: was ${was[0]} in the recorded version, now ${is[0]} in the current version`] : [];
    });
}

/** @Query("...") and similar settings, paired when the annotation occurs once in each version. */
function changedAnnotations(baseline: string[], current: string[]): string[] {
    const settings = (facts: string[], other: string[]) => {
        const out = new Map<string, string[]>();
        for (const fact of facts) {
            const m = other.includes(fact) ? null : /^Annotation value: ((?:\w+: )?[\w.]+)\((.*)\)$/.exec(fact);
            if (m) out.set(m[1], [...(out.get(m[1]) ?? []), m[2]]);
        }
        return out;
    };
    const old = settings(baseline, current), now = settings(current, baseline);
    return [...old].flatMap(([name, was]) => was.length === 1 && now.get(name)?.length === 1
        ? [`Annotation changed: ${name} was ${was[0]} in the recorded version, now ${now.get(name)![0]} in the current version`] : []);
}

/** Observed before/after facts, not execution guarantees. */
export function deltaFacts(baseline: string[], current: string[], intent: string, limit = 8): string[] {
    current = current.filter(fact => !newlyReported(fact,baseline));
    const ops = intentOperations(intent);
    const deltas: string[] = [];
    const dataCount = /^Data access counts: (\S+) reads=(\d+) writes=(\d+)$/;
    const newData = new Map(current.flatMap(f => {const m=dataCount.exec(f); return m ? [[m[1],m] as const] : [];}));
    for (const f of baseline) {
        const old = dataCount.exec(f), now = old && newData.get(old[1]);
        if (old && now && (old[2] !== now[2] || old[3] !== now[3]))
            deltas.push("Data access changed: "+old[1]+" reads "+old[2]+" → "+now[2]+", writes "+old[3]+" → "+now[3]);
    }
    if (baseline.includes(BUSINESS_COMPLETE) && current.includes(BUSINESS_COMPLETE)) {
        const keys = new Set([...baseline,...current].map(dataKeyFromFact).filter((key): key is string => !!key));
        for (const key of keys) {
            const old = baseline.filter(f=>dataKeyFromFact(f)===key), now = current.filter(f=>dataKeyFromFact(f)===key);
            if (old.length && !now.length) deltas.push("Observed data access removed: "+key);
            else if (!old.length && now.length) deltas.push("Observed data access added: "+key);
        }
    }
    deltas.push(...changedStatements(baseline,current));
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
export function compareFacts(recorded: string[], current: string[], intent: string, constants: string[] = []) {
    const baseline = withLogicFacts(recorded);
    const logic = compareLogic(baseline,current);
    const comparableContext = baseline.includes(CONTEXT_COMPLETE) && current.includes(CONTEXT_COMPLETE);
    const comparableBusiness = baseline.includes(BUSINESS_COMPLETE) && current.includes(BUSINESS_COMPLETE);
    const comparable = (text: string) => {
        // Logic facts are compared by meaning below, not as added/removed text.
        if (isLogicFact(text) || text.startsWith("Boolean logic coverage")) return false;
        if (text.startsWith("Business fact coverage:")) return false;
        if (/^(Business:|Data access:)/.test(text)) return comparableBusiness;
        if (text.startsWith("Data access counts:")) return baseline.some(f=>f.startsWith(text.split(" reads=")[0]+" reads=")) &&
            current.some(f=>f.startsWith(text.split(" reads=")[0]+" reads="));
        return !text.startsWith("Call context") || (comparableContext && text.startsWith("Call context: "));
    };
    const added = current.filter(text => !baseline.includes(text) && !newlyReported(text,baseline) && comparable(text));
    const removed = baseline.filter(text => !current.includes(text) && comparable(text));
    const delta = toDeltaEvidence([...constants.slice(0,6), ...changedAnnotations(baseline,current).slice(0,4), ...deltaFacts(baseline,current,intent),
        ...(logic?.values ?? []).map(change => change.text).filter(text => text.length <= 240).slice(0,4)]);
    return {added,removed,delta,logic,hasVisibleChange: added.length > 0 || removed.length > 0 || delta.length > 0 ||
        Boolean(logic?.reach.some(pair => pair.textChanged))};
}

const COMPLETE = [BUSINESS_COMPLETE, CONTEXT_COMPLETE, "Boolean logic coverage: complete"];
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const lastName = (call: string) => call.split(".").pop()!;
/** getHours, setHours and isHours are all about "hours". */
const property = (name: string) => name.replace(/^(?:get|set|is|has)(?=[A-Z])/, "").replace(/^[A-Z](?![A-Z_])/, c => c.toLowerCase());
const wordsOf = (text: string) => new Set((text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase().match(/[a-z]{3,}/g) ?? [])
    .filter(word => !/^(?:get|set|has|must|call|calls|calling|check|with|when|only|before|after|the|and|not|for|from|this|that|its)$/.test(word)).map(word => word.replace(/(?:ing|ed|s)$/, "")));

/** Texts, calls, types and constants in a piece of code. Plain variables say nothing about what it is for. */
const tokens = (code: string) => new Set([...code.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]!).filter(text => /\w{2,}/.test(text))
    .concat((code.replace(/"(?:[^"\\]|\\.)*"/g, "").match(/[A-Za-z_$][\w$]*(?=\()|\b[A-Z][\w$]*/g) ?? [])));
const inside = (fact: string) => fact.replace(/ \[inside .*$/, "");
export const GETTER = /(?:^|\.)(?:get|is|has)[A-Z]\w*$/;

/** Calls whose order among each other is different now. */
export function swapped(before: string[], after: string[]): Set<string> {
    const shared = before.filter(call => after.includes(call) && !GETTER.test(call));
    return new Set(shared.flatMap((a, i) => shared.slice(i + 1).flatMap(b => after.indexOf(a) > after.indexOf(b) ? [a, b] : [])));
}

interface Subject {
    names: Set<string>; dropped: Set<string>; reached: Set<string>; whole: boolean;
    /** Only written in another way. */
    unchanged: boolean;
    /** Names that are in here only because the order is another one. */
    moved: Set<string>;
    /** Names that are in here only because an argument is another one, with the arguments that are gone. */
    passed: Map<string, Set<string>>;
    /** Calls, values and arguments the code no longer has. */
    gone: Set<string>;
    /** The calls behind the names, with the object they are made on. */
    calls: Set<string>;
}

/**
 * What the change itself is about: the names in conditions, calls and values that are different now. `reached` holds what is
 * only done in other cases because of that. `whole` is false when something else changed as well or could not be read.
 */
export function changeSubject(before: readonly string[], after: readonly string[]): Subject {
    const names = new Set<string>(), old = counts([...before]), now = counts([...after]);
    const guards = (own: readonly string[], other: readonly string[]) => own.filter(fact => fact.startsWith("Business: Guard: ") && !other.includes(fact)).flatMap(fact => {
        const code = inside(fact).replace(/^Business: Guard: /, "");
        return [...code.replace(/"[^"]*"/g, "").match(IDENTIFIER) ?? [], ...tokens(code)].filter(name => !/^(?:null|true|false|this|new)$/.test(name));
    });
    const [gone, fresh] = [guards(before, after), guards(after, before)], moved = [...gone.filter(name => !fresh.includes(name)), ...fresh.filter(name => !gone.includes(name))];
    // "if (!done) { ... }" and "if (done) return; ..." reach every call under the same condition. Only the writing changed.
    const reach = (facts: readonly string[], call: string) => facts.filter(fact => fact.startsWith(`Reach condition: ${call} · `)).join();
    const context = (facts: readonly string[], call: string) => facts.filter(fact => fact.startsWith(`Call context: ${call} · `)).join();
    const equal = (a: string, b: string, call: string) => a.includes("unknown") || b.includes("unknown") ? a === b && context(before, call) === context(after, call) :
        a === b || !a.includes(",Reach ") && !b.includes(",Reach ") && compareExpr(...[a, b].map(fact => parseExpr(fact.slice(fact.indexOf(" · ") + 3))) as [ReturnType<typeof parseExpr>, ReturnType<typeof parseExpr>]).outcome === "same";
    // For a getter that is called twice no condition is recorded, and it does nothing by itself.
    const same = (call: string) => reach(before, call) ? Boolean(reach(after, call)) && equal(reach(before, call), reach(after, call), call) : !reach(after, call) && GETTER.test(call) && old.get(call) === now.get(call);
    const known = [...old.keys()].filter(call => reach(before, call)), rewritten = !moved.length && known.length > 0 && [...old.keys()].every(call => !now.has(call) || same(call));
    for (const name of moved.length ? moved : rewritten ? [] : gone) names.add(name);
    const counted = [...new Set([...old.keys(), ...now.keys()])], recounted = counted.filter(call => old.get(call) !== now.get(call));
    for (const call of recounted) names.add(lastName(call));

    // Returned, thrown and assigned values. Where a plain return stands shows in the conditions of the calls after it.
    const values = (facts: readonly string[]) => facts.filter(fact => /^Business: (?!Guard|Invocation)/.test(fact) && !fact.startsWith("Business: Return: void"));
    const other = (own: string[], than: string[]) => { const texts = than.map(inside); return own.filter(fact => !texts.includes(inside(fact))); };
    const [was, is] = [other(values(before), values(after)), other(values(after), values(before))], [wasNames, isNames] = [was, is].map(facts => new Set(facts.flatMap(fact => [...tokens(fact.replace(/^Business: [^:]+: /, ""))]))) as [Set<string>, Set<string>];
    const differ = [...wasNames].filter(name => !isNames.has(name)).concat([...isNames].filter(name => !wasNames.has(name)));
    for (const name of differ.length ? differ : [...wasNames]) names.add(name);
    for (const fact of [...was, ...is]) { const target = /^Business: Assignment: (?:this\.)?([\w$]+) = /.exec(fact)?.[1]; if (target) names.add(target); }
    // Another value of a constant concerns whatever the constant is used for.
    const constants = (facts: readonly string[]) => new Map(facts.flatMap(fact => { const m = /^Constant used: ([\w$.]+) = (.+)$/.exec(fact); return m ? [[m[1]!, m[2]!] as const] : []; })), [oldValues, newValues] = [constants(before), constants(after)];
    for (const [name, value] of oldValues) if (newValues.has(name) && newValues.get(name) !== value) {
        const short = lastName(name), using = before.filter(fact => fact.startsWith("Business: ") && new RegExp(`\\b${short.replace(/\$/g, "\\$")}\\b`).test(inside(fact)));
        for (const word of [short, ...using.flatMap(fact => [...tokens(inside(fact).replace(/^Business: [^:]+: /, ""))]), ...tokens(value)]) names.add(word);
    }
    // The same statement under another condition, unless a call in it shows that the condition is the same.
    const relocated = values(before).filter(fact => !after.includes(fact) && !was.includes(fact) && !counted.some(call => fact.includes(call + "(") && same(call))).flatMap(fact => [...tokens(fact), ...fact.replace(/^Business: [^:]+: /, "").match(/^[\w$.]+(?= = )/) ?? []]);
    const reached = new Set([...relocated, ...counted.filter(call => !recounted.includes(call) && !same(call) && (reach(before, call) && reach(after, call) || context(before, call) !== context(after, call)))]);

    // refund(a, 10) and refund(a, 5) are the same call with another argument.
    const written = (facts: readonly string[]) => facts.flatMap(fact => /^Business: Invocation: (.+)$/.exec(inside(fact))?.[1] ?? []), [said, says] = [written(before), written(after)];
    const [older, newer] = [said.filter(text => !says.includes(text)), says.filter(text => !said.includes(text))], passed = new Map<string, Set<string>>(), callee = (text: string) => /^([\w$.]+)\(/.exec(text)?.[1];
    const calls = new Set([...recounted, ...reached]), argument = (text: string) => new Set([...tokens(text.slice(text.indexOf("(") + 1)), ...text.match(/\b(?:true|false|null|\d+)\b/g) ?? []]);
    for (const text of [...older, ...newer]) {
        const call = callee(text), name = call && lastName(call);
        if (!call || !name) continue;
        calls.add(call);
        if (recounted.includes(call)) continue;
        if (!names.has(name)) passed.set(name, new Set());
        names.add(name);
        const kept = new Set(newer.filter(other => callee(other) === call).flatMap(other => [...argument(other)]));
        if (older.includes(text)) for (const part of argument(text)) if (!kept.has(part)) passed.get(name)?.add(part);
    }
    const order = swapped(firstOrder([...before]), firstOrder([...after])), movedOnly = new Set<string>();
    for (const call of order) {
        const name = lastName(call);
        calls.add(call);
        if (!names.has(name)) { names.add(name); movedOnly.add(name); }
    }
    // The object a call is made on says nothing about the change.
    for (const call of counted) if (call.includes(".")) names.delete(call.split(".")[0]!);
    const unread = (own: readonly string[], than: readonly string[]) => own.some(fact => !than.includes(fact) && /^(?:Constant used: |Annotation|Explicit annotation|Unresolved annotation|Modifier: )/.test(fact) && !(fact.startsWith("Constant used: ") && names.has(/: ([\w$]+)/.exec(fact)![1]!)));
    // A value of which nothing can be named, such as "return 1", still is a change.
    const read = COMPLETE.every(line => before.includes(line) && after.includes(line)) && !unread(before, after) && !unread(after, before) && !([...was, ...is].length && !names.size);
    const texts = new Set(is.flatMap(fact => [...tokens(inside(fact))]));
    const lost = [...recounted.filter(call => !now.has(call)).map(lastName), ...was.flatMap(fact => [...tokens(inside(fact).replace(/^Business: [^:]+: /, ""))]).filter(name => !texts.has(name)), ...[...passed.values()].flatMap(parts => [...parts])].filter(name => /\w{3,}/.test(name) && !/^(?:true|false|null)$/.test(name));
    return { names, gone: new Set(lost), dropped: new Set(gone.filter(name => names.has(name) && !fresh.includes(name))), reached, moved: movedOnly, passed, calls,
        whole: names.size > 0 && read, unchanged: names.size === 0 && read && !relocated.length && counted.every(same) };
}

type Intent = Pick<Decision, "requirement" | "reason" | "dataKeys">;
/** The rule without its reason and without the example that shows it. */
export const ruleOf = (decision: Intent) => (decision.requirement ?? decision.reason).replace(/\s*Reason: .*$/s, "").replace(/,? so that\b.*$/s, "").replace(/; with .+? it (?:calls|returns|throws|does|makes) .*$/s, "").replace(/^[\w$.]+#\w+(?= must\b)/, "");

/** 10: the decision names what changed. 5: it is about the same property. 0: nothing shows that it is concerned. */
export function concern(decision: Intent, names: ReadonlySet<string>): number {
    const rule = ruleOf(decision), said = new Set(rule.match(IDENTIFIER) ?? []);
    // A name in small letters may be any word, unless it stands there as a call. A text such as "order-created" is no name in the code.
    const named = [...names].filter(name => /^[\w$]+$/.test(name) ? said.has(name) && (/[A-Z_]/.test(name) || new RegExp(`\\.${name.replace(/\$/g, "\\$")}\\b|"${name.replace(/\$/g, "\\$")}"`).test(rule)) : rule.includes(name));
    if (named.length) return 10;
    const properties = new Set([...names].map(property));
    return (decision.dataKeys ?? []).some(key => properties.has(key.split("#").pop()!)) || [...said].some(word => property(word) !== word && properties.has(property(word))) ? 5 : 0;
}

const ORDER = /\b(?:before|after|first|then|until|once|earlier|later|following)\b/i;
/** Rules that only say what comes first hold in every case in which both happen. */
const onlyOrder = (rule: string) => /\b(?:before|after)\b/i.test(rule) && !/\b(?:only|never|not|unless|except|if|when|every|always|without)\b/i.test(rule);

/** The changed names this rule can be about: another order says nothing to a rule about a condition, another argument nothing to a rule about the order. */
export function concerning(decision: Intent, subject: ReturnType<typeof changeSubject>): Set<string> {
    const rule = ruleOf(decision), has = (part: string) => rule.includes(part);
    return new Set([...subject.names].filter(name => subject.moved.has(name) ? ORDER.test(rule) : !subject.passed.has(name) || !onlyOrder(rule) || [...subject.passed.get(name)!].some(has)));
}

/** True when less is different from this version than from the other one: the code went back to it, with something new in it. */
export function closer(version: readonly string[], other: readonly string[], now: readonly string[]): boolean {
    const [near, far] = [version, other].map(facts => changeSubject(facts, now).names) as [Set<string>, Set<string>], said = /^(?:Business: |Constant used: |(?:Explicit|Unresolved) annotation: |Annotation value: )/;
    const distance = (facts: readonly string[]) => facts.filter(fact => said.test(fact) && !now.includes(fact)).length + now.filter(fact => said.test(fact) && !facts.includes(fact)).length;
    return near.size > 0 && [...near].every(name => far.has(name)) && (near.size < far.size || distance(version) < distance(other));
}

/** Two pieces of code that ask or do the same kind of thing. The object a call is made on may well stand in both without that. */
export function alike(a: string, b: string): boolean {
    const words = (code: string): string[] => (code.replace(/"[^"]*"/g, "").match(/[A-Za-z_$][\w$]*\b(?!\s*\.\s*[A-Za-z_$])/g) ?? []).filter(word => !/^(?:null|true|false|this|new|equals)$/.test(word));
    return words(a).some(word => words(b).includes(word));
}

/**
 * One save can hold several changes. `open` holds the names of those no decision speaks of, `decided` the names of the others.
 * What stands in one condition or statement is one change.
 */
export function newParts(before: readonly string[], after: readonly string[], decisions: Intent[]): { open: Set<string>; decided: Set<string> } {
    const subject = changeSubject(before, after), { names } = subject, open = new Set<string>(), decided = new Set<string>();
    const statements = (own: readonly string[], than: readonly string[]) => own.filter(fact => !than.includes(fact) && /^Business: (?!Invocation|Return: void)/.test(fact)), kind = (fact: string) => fact.split(": ")[1];
    const [gone, come] = [statements(before, after), statements(after, before)], said = (fact: string) => [...names].filter(name => inside(fact).includes(name));
    // The old and the new version of a statement belong together.
    const version = (fact: string, other: string, own: string[], others: string[]) => kind(fact) === kind(other) && ([own, others].every(list => list.filter(item => kind(item) === kind(fact)).length === 1) || alike(inside(fact).replace(/^Business: [^:]+: /, ""), inside(other).replace(/^Business: [^:]+: /, "")));
    const parts: string[][] = [...gone.map(fact => [...new Set([...said(fact), ...come.filter(other => version(fact, other, gone, come)).flatMap(said)])]), ...come.filter(other => !gone.some(fact => version(fact, other, gone, come))).map(said)], together = new Set<string>(parts.flat());
    // What a decision says about unchanged statements covers no change.
    const relevant = decisions.filter(decision => checkRule(decision, before, after) !== "kept");
    for (const part of [...parts, ...[...names].filter(name => !together.has(name)).map(name => [name])]) {
        const known = relevant.some(decision => { const rule = ruleOf(decision); return concern({ requirement: rule, reason: rule, dataKeys: decision.dataKeys }, new Set(part)) > 0 || !silentAbout({ requirement: rule, reason: "" }, part); });
        for (const name of part) (known ? decided : open).add(name);
    }
    for (const name of decided) open.delete(name);
    return { open, decided };
}

/** A new lexical step or changed reach context. A candidate, not a proved behavior change. */
export interface AddedCode {
    code: string; when: string; names: string[];
    kind?: "count" | "context" | "guard";
    previousWhen?: string;
}

/** Compare occurrence counts and contexts, not a set of call names. Only brand-new subjects
 * can produce automatic new-step drafts; other changes are investigation candidates. */
export function addedCode(before: readonly string[], after: readonly string[], decisions: Intent[]): AddedCode[] {
    if (![before, after].every(facts => facts.includes(BUSINESS_COMPLETE))) return [];
    const steps = (facts: readonly string[]) => facts.flatMap(fact => {
        const m = /^Business: (Invocation|Assignment|Throw|Return|Guard|Loop condition|Switch selector): (.+?)(?: \[inside (.+)\])?$/.exec(fact);
        return m && m[2] !== "void" ? [{ kind: m[1]!, code: m[2]!, when: m[3] ?? "" }] : [];
    });
    const old = steps(before), now = steps(after), unmatched = [...old], additions: typeof now = [];
    const same = (a: typeof old[number], b: typeof old[number]) => a.kind === b.kind && a.code === b.code;
    for (const step of now) {
        const at = unmatched.findIndex(other => same(step, other) && other.when === step.when);
        if (at >= 0) unmatched.splice(at, 1); else additions.push(step);
    }
    const found: AddedCode[] = [];
    for (const step of additions) {
        const {code, when} = step;
        if (/^(?:System\.(?:out|err)|log(?:ger)?)\./i.test(code) || step.kind === "Invocation" && GETTER.test(code.replace(/\(.*$/s, ""))) continue;
        const at = unmatched.findIndex(other => same(step, other));
        const previous = at < 0 ? undefined : unmatched.splice(at, 1)[0];
        const kind = previous ? "context" : old.some(other => same(step, other)) ? "count" :
            /^(?:Guard|Loop condition|Switch selector)$/.test(step.kind) ? "guard" : undefined;
        // A replaced value belongs to the existing logic, not a newly introduced effect.
        if (!kind && unmatched.some(other => other.kind === step.kind && alike(other.code, code))) continue;
        const names = [...new Set(code.match(/\b[A-Z]\w*\.[A-Z][A-Z0-9_]+\b|\b[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+(?=\()|\b[A-Z]\w*(?:Exception|Error)\b/g) ?? [])]
            .filter(name => kind || !before.some(fact => fact.startsWith("Business: ") && fact.includes(name)))
            .map(name => /^[A-Z]\w*\.[A-Z]/.test(name) ? lastName(name) : name);
        if (!names.length && step.kind === "Assignment") {
            const target = /^([\w$.]+)\s*[-+*/]?=/.exec(code)?.[1];
            if (target) names.push(target);
        }
        if (!names.length && kind) names.push(...[...new Set(code.match(/[A-Za-z_$][\w$]*/g) ?? [])].filter(word => !/^(?:true|false|null|this)$/.test(word)).slice(0, 4));
        if (!names.length || decisions.some(decision => names.some(name => exact(name).test(ruleOf(decision)) || /^[A-Z][A-Z0-9_]+$/.test(name) && new RegExp("(?<![\\w$])" + name + "(?![\\w$])").test(ruleOf(decision))))) continue;
        found.push({code, when, names, ...(kind ? {kind} : {}), ...(previous ? {previousWhen: previous.when} : {})});
    }
    return found;
}

/** What a rule names in code: conditions, calls, constants, exceptions and texts. What is passed to a call is not what the rule is about. */
export function namedCode(rule: string): { code: string[]; words: string } {
    const code = new Set<string>();
    let words = rule.replace(/(?<=\(|[=!]= ?)'([^']*)'/g, '"$1"').replace(/(\)|\b[a-z][\w$]*) is (not )?null\b/g, (_, value, not) => `${value} ${not ? "!" : "="}= null`);
    for (const pattern of [/[\w$]+(?:\.[\w$]+)*(?:\([^()]*\))?(?:\.equals\([^()]*\)|\s*(?:[=!]=|[<>]=?)\s*(?:"[^"]*"|[\w$.]+(?:\(\))?))/g, /[\w$]+(?:\.[\w$]+)*\([^()]*\)?/g, /"[^"]+"/g,
        /\b[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+/g, /\b[A-Z]\w*\.[A-Z][A-Z0-9_]+\b|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[A-Z]\w*(?:Exception|Error)\b/g])
        words = words.replace(pattern, found => { const text = found.replace(/\.$/, ""); code.add(/^[\w$.]+\(/.test(text) && !/\.equals\(|[=<>]/.test(text) ? text.replace(/\(.*$/s, "(") : text); return " "; });
    return { code: [...code], words };
}

/** The statements of a method in their order. A catch block says what it catches. */
function statementsOf(facts: readonly string[]): string[] {
    let caught = "";
    return facts.filter(fact => fact.startsWith("Business: ")).map(fact => { caught = /^Business: Catch: ([\w$.| ]+)/.exec(fact)?.[1]?.trim() ?? caught; return fact.slice(10).replace(/(\[inside (?:.* > )?)catch\b/, (_, start) => `${start}catch ${caught}`); });
}
/** What a developer or a model can choose from when a rule names no code. */
export const ruleLines = (facts: readonly string[]) => [...new Set(statementsOf(facts))];

const plain = (line: string) => line.replace(/ \[inside .*$/, "");
export const exact = (text: string) => new RegExp((/^[\w$]/.test(text) ? "(?<![\\w$.])" : "") + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + (/[\w$]$/.test(text) ? "(?![\\w$])" : ""));
const isCondition = (rule: string) => /\b(?:only|if|unless|when|before|after|until)\b/i.test(rule);

/** The statements a rule is about, and those that decide what their conditions and values are. */
function partOf(lines: string[], code: readonly string[], rule: string, picked: boolean) {
    const said = lines.map(line => code.filter(text => picked ? plain(line) === text : exact(text).test(line)));
    // Of several places that say the same, those count that also say something else of the rule.
    const own = lines.filter((_, i) => said[i]!.some(text => said[i]!.length > 1 || !said.some(other => other.length > 1 && other.includes(text))));
    const made = new Set(lines.flatMap(line => /^Local initialization: ([\w$]+) = new /.exec(line)?.[1] ?? [])), names = (text: string) => (text.replace(/"[^"]*"/g, "").match(/(?<![\w$.])[a-z_$][\w$]*(?![\w$(])/g) ?? []);
    // What goes into another call only tells how a value came about, not what it is.
    const used = new Set<string>(), queue: string[] = [], passed = new Set<string>(), use = (text: string, given = "") => { for (const name of names(text)) if (!used.has(name)) { used.add(name); queue.push(name); } for (const name of names(given)) passed.add(name); };
    for (const line of own) {
        const call = /^Invocation: ([^(]*)\((.*)\)$/s.exec(plain(line));
        for (const guard of line.slice(plain(line).length).matchAll(/(?:if|else) (.+?)(?= > (?:if|else|loop|catch|finally)\b|\]$)/g)) use(guard[1]!);
        // A rule about when something is called says nothing about the values passed to it.
        if (!call) use(plain(line).replace(/^[^:]+: (?:[\w$]+ [-+*/]?= )?/, "")); else if (!isCondition(rule)) use(call[2]!);
    }
    const last = lines.lastIndexOf(own[own.length - 1]!), values: string[] = [];
    for (let name = queue.shift(); name; name = queue.shift())
        for (const [i, line] of lines.entries()) if ((i < last || /\bloop\b/.test(line)) && !own.includes(line) && !values.includes(line) && (exact(name).test(/^(?:Local initialization|Assignment): ([\w$.]+)/.exec(line)?.[1] ?? "") ||
            made.has(name) && line.startsWith(`Invocation: ${name}.`) && !/^Invocation: [\w$]+\.(?:get|is|has|size|contains)\w*\(/.test(line))) { values.push(line); const value = plain(line).replace(/^[^=(]*[=(]/, ""); use(value.replace(/(?<=[\w$])\(.*\)/s, "()"), value); }
    const far = lines.filter(line => !own.includes(line) && !values.includes(line) && [...passed].some(name => !used.has(name) && exact(name).test(/^(?:Local initialization|Assignment): ([\w$.]+)/.exec(line)?.[1] ?? "")));
    return { own, far, values: lines.filter(line => values.includes(line)), last, objects: new Set(own.flatMap(line => names(plain(line))).filter(name => made.has(name))),
        exits: lines.slice(0, last).filter(line => /^(?:Return|Throw): /.test(line) && !own.includes(line)) };
}

/** A statement the model picked has to speak of what the rule speaks of, and no changed one may do so more. Otherwise a wrong pick would hide a conflict. */
function fits(rule: string, picked: readonly string[], before: readonly string[], after: readonly string[]): boolean {
    const [old, now] = [statementsOf(before), statementsOf(after)], times = (lines: string[], line: string) => lines.filter(other => other === line).length, words = wordsOf(rule);
    const shared = (lines: readonly string[]) => Math.max(0, ...lines.map(line => [...wordsOf(plain(line))].filter(word => words.has(word)).length));
    return shared(picked) > 0 && shared(picked) >= shared([...old, ...now].filter(line => times(old, line) !== times(now, line)));
}

/** An early exit that is only taken in cases in which there was one before. */
const narrower = (exit: string, old: string[]) => { const cases = (line: string) => (/if (.*)\]$/.exec(line)?.[1] ?? "").split(" || ");
    return old.some(other => plain(other) === plain(exit) && cases(exit).every(text => text && cases(other).includes(text))); };

export type ClaimCheck = "kept" | "changed" | "open" | "unread";
/**
 * Checks in the code whether a change can concern a rule at all. "kept": the statements the rule is about, their conditions, the values in them
 * and the ways to get there are as before. "changed": one of them is not. "open": the code does not show what the rule is about.
 * "unread": the facts do not hold the whole method.
 * `picked` are the statements of a rule in business words.
 */
export function checkRule(decision: Intent, before: readonly string[], after: readonly string[], picked?: readonly string[]): ClaimCheck {
    const rule = ruleOf(decision), named = namedCode(rule), code = picked?.map(plain) ?? named.code;
    if (![before, after].every(facts => facts.includes(BUSINESS_COMPLETE))) return "unread";
    if (!code.length) return "open";
    const [old, now] = [statementsOf(before), statementsOf(after)], subject = changeSubject(before, after);
    const [was, is] = [partOf(old, code, rule, Boolean(picked)), partOf(now, code, rule, Boolean(picked))];
    if (!code.every(text => old.some(line => picked ? plain(line) === text : exact(text).test(line))) || /\b(?:start|begin|beginning)\b/i.test(rule)) return "open";
    const differ = (a: string[], b: string[]) => a.join("\n") !== b.join("\n");
    if (onlyOrder(rule)) {
        const order = (lines: string[]) => lines.filter(line => /^Invocation: /.test(line) && code.some(text => picked ? plain(line) === text : exact(text).test(plain(line).slice(12).replace(/\(.*$/s, "("))));
        if (differ(order(old), order(now)) || differ(was.values, is.values) || differ(was.exits, is.exits)) return "changed";
        // A call can stay in textual order but be skipped through a new guard, loop or catch.
        const control = (lines: string[]) => lines.filter(line => /^(?:Guard|Loop condition|Switch selector|Catch|Throw|Return): /.test(line));
        if (differ(control(old), control(now))) return "open";
    } else {
        if (differ(was.own, is.own) || differ(was.values, is.values)) return "changed";
        // A condition on something the rule names, which its own statements only pass on: "not without customer.getEmail()".
        const guards = (lines: string[], than: string[]) => lines.filter(line => /^(?:Guard|Loop condition|Switch selector): /.test(line) && !than.includes(line)), decides = [...was.own, ...is.own].map(line => /^(?:Invocation|Assignment|Local initialization): /.test(line) ? line.slice(plain(line).length) : line).join("\n");
        if ([...guards(old, now), ...guards(now, old)].some(line => code.some(text => !picked && text.includes("(") && exact(text).test(line) && !exact(text).test(decides)))) return "changed";
        if (/\b(?:end|last|finally)\b/i.test(rule) && differ(old.slice(was.last), now.slice(is.last))) return "changed";
        if (is.exits.some(exit => !was.exits.includes(exit) && !narrower(exit, was.exits))) return "changed";
        // awards.clear() after awards.add(...), or awards handed to something new.
        const callee = (line: string) => line.replace(/\(.*$/s, ""), own = new Set(was.own.map(callee)), receivers = [...own].flatMap(call => /^Invocation: ([\w$.]+)\.[\w$]+$/.exec(call)?.[1] ?? []);
        const undoes = (line: string) => receivers.some(name => callee(line).startsWith(`Invocation: ${name}.`) && /\.(?:clear|remove|retain|reset|poll|pop)\w*$/.test(callee(line))) ||
            [...was.objects].some(name => new RegExp(`^Invocation: ${name}\\.(?!(?:get|is|has|size|contains)\\w*\\()|[(,] ?${name}[,)]`).test(line));
        if (now.some(line => !old.includes(line) && line.startsWith("Invocation: ") && !own.has(callee(line)) && undoes(line))) return "changed";
    }
    const constants = (facts: readonly string[]) => facts.filter(fact => /^Constant used: /.test(fact) && [...was.own, ...was.values].some(line => exact(/^Constant used: (?:.*\.)?([\w$]+) =/.exec(fact)![1]!).test(line)));
    if (differ(constants(before), constants(after))) return "changed";
    if (!onlyOrder(rule) && differ(was.far, is.far) || picked && !fits(rule, picked, before, after)) return "open";
    // What the rule says besides may be about the rest of the change.
    const rest = { requirement: picked ? rule : named.words, reason: "" }, own = was.own.join("\n");
    return silentAbout(rest, picked ? [...changedWords(before, after)] : [...subject.names].filter(name => !own.includes(name))) ? "kept" : "open";
}

/** What the rule demands no longer happens for some inputs, or what it forbids now does. Found by running both versions, not by a model. */
export function seenToBreak(decision: Intent, before: readonly string[], after: readonly string[], runs: { stopped?: { call: string; inputs: string }[]; started?: { call: string; inputs: string }[] }): string | undefined {
    const rule = ruleOf(decision), { code } = namedCode(rule), forbids = /\b(?:only|not|never|unless|without|no)\b/i.test(rule);
    if (onlyOrder(rule)) return undefined;
    // Next to a constant the call says little: awards.add(...) stands there for every award.
    const done = statementsOf(before).filter(line => line.startsWith("Invocation: ")).map(plain), constants = code.filter(text => /^(?:\w+\.)?[A-Z][A-Z0-9_]+$/.test(text) && done.some(line => exact(text).test(line)));
    const says = constants.length ? (call: string) => constants.some(text => exact(text).test(call)) : (call: string) => code.some(text => text.endsWith("(") && !GETTER.test(text.slice(0, -1)) && call.replace(/\(.*$/s, "").split(".").pop() === lastName(text.slice(0, -1)));
    // Gone from the whole method, and not moved into another one of the class.
    const [old, now] = [statementsOf(before), statementsOf(after)].map(lines => lines.filter(line => line.startsWith("Invocation: ")).map(plain)) as [string[], string[]], calls = (lines: string[], text: string) => lines.some(line => exact(text).test(line));
    const missing = forbids || now.some(line => /^Invocation: \w+\(/.test(line) && !old.includes(line)) ? undefined : (constants.length ? constants : code.filter(text => text.endsWith("(") && !GETTER.test(text.slice(0, -1)))).find(text => calls(old, text) && !calls(now, text));
    if (missing) return `The recorded version ${constants.length ? "uses" : "calls"} ${missing.replace(/\($/, "")}, the current one no longer does.`;
    const found = (forbids ? runs.started : runs.stopped)?.find(({ call }) => says(call));
    return found && `With ${found.inputs}, the ${forbids ? "current" : "recorded"} version calls ${found.call}, the ${forbids ? "recorded" : "current"} one does not.`;
}

/**
 * The same for a rule about another method than the one that changed. Its own code is as before, so it can only be concerned
 * when that calls the changed method and gets something else back, or when less is done there.
 */
export function checkRuleOfCaller(decision: Intent, own: readonly string[], method: string, before: readonly string[] | undefined, after: readonly string[], picked?: readonly string[]): ClaimCheck {
    const rule = ruleOf(decision), named = namedCode(rule), code = picked?.map(plain) ?? named.code, lines = statementsOf(own);
    if (!own.includes(BUSINESS_COMPLETE)) return "unread";
    if (!code.length || !/^[\w$.]+#\w+ must\b/.test(decision.requirement ?? decision.reason) || !code.every(text => lines.some(line => picked ? plain(line) === text : exact(text).test(line)))) return "open";
    if (picked && !fits(rule, picked, before ?? [], after)) return "open";
    const part = partOf(lines, code, rule, Boolean(picked)), call = new RegExp(`(?<![\\w$])${method.replace(/\$/g, "\\$")}\\(`);
    // "Only if history.write(id, awards) returns true" says nothing about which awards are written, as long as nothing else in the rule does.
    const bare = lines.map(line => line.replace(/(?<=(?:\bif|Guard:) .*[\w$]\.[\w$]+)\((?:[^()]|\([^()]*\))*\)/g, "()")), pieces = code.map(text => text.replace(/\(.*$/s, "("));
    const direct = !picked && isCondition(rule) && code.every(text => text.endsWith("(")) ? partOf(bare, pieces, rule, false) : part;
    if (![...direct.own, ...direct.values].some(line => call.test(line))) return "kept";
    if (!before || ![before, after].every(facts => facts.includes(BUSINESS_COMPLETE))) return "unread";
    const subject = changeSubject(before, after), done = (facts: readonly string[]) => counts([...facts].filter(fact => !/(?:^|\.)(?:get|set|is|has|add)[A-Z]?\w* = /.test(fact))), [old, now] = [done(before), done(after)];
    if ([...old].some(([name, count]) => (now.get(name) ?? 0) < count) || !silentAbout({ requirement: picked ? rule : named.words, reason: "" }, subject.names)) return "open";
    const results = (facts: readonly string[]) => { const all = statementsOf(facts), ends = all.filter(line => /^(?:Return|Throw|Catch): (?!void)/.test(line)).map(plain); const { own, values } = partOf(all, ends, "", true); return [...own, "", ...values].join("\n"); };
    return onlyOrder(rule) || results(before) === results(after) ? "kept" : "changed";
}

/** True when everything the decision speaks of is as before, so that a change which is about something else cannot break it. */
export function untouched(decision: Intent, subject: ReturnType<typeof changeSubject>, before: readonly string[]): boolean {
    // What is passed to a call is not what the rule is about: apply(coupon) says nothing about an expired coupon.
    const rule = ruleOf(decision), words = wordsOf(rule.replace(/(?<=\w\.\w+)\([\w$., ]*\)/g, "")), known = [...counts([...before]).keys()], names = concerning(decision, subject);
    // A decision in business words alone may be about anything.
    // What a decision was linked to when it was made may be more than its rule speaks of.
    const named = known.some(call => mentionsOperation(rule, call));
    if (!subject.whole || concern(named ? { requirement: rule, reason: rule } : decision, names) || !known.some(call => mentionsOperation(rule, call) || new RegExp("\\b" + lastName(call) + "\\(").test(rule)) && (!decision.dataKeys?.length || subject.reached.size && !/^[\w$.]+#\w+ must\b/.test(decision.requirement ?? decision.reason))) return false;
    const touches = (name: string) => [...wordsOf(name)].some(word => words.has(word));
    // "Save before the refund" holds in every case in which there is a refund, as long as the order is the same.
    return ![...names].some(touches) && (onlyOrder(rule) || ![...subject.reached].some(call => touches(lastName(call))));
}

/** A rule in business words that speaks of nothing that changed. When calls are reached in other cases now, words alone do not tell. */
export const silentOn = (decision: Intent, subject: ReturnType<typeof changeSubject>): boolean => subject.whole && !subject.reached.size && silentAbout(decision, [...subject.names, ...subject.calls]);

/** Neither the rule nor its reason speaks of these names, in code or in words: "cancelled" for setCancelled. */
export function silentAbout(decision: Intent, names: Iterable<string>): boolean {
    const said = [...wordsOf([decision.requirement ?? "", decision.reason].join(" "))], alike = (a: string, b: string) => a === b || Math.min(a.length, b.length) > 4 && (a.startsWith(b) || b.startsWith(a));
    return ![...names].some(name => [...wordsOf(name)].some(word => said.some(other => alike(word, other))));
}

/** Words that stand only in the statements that changed. What the unchanged ones say as well does not tell the two apart. */
export function changedWords(before: readonly string[], after: readonly string[]): Set<string> {
    const lines = (facts: readonly string[]) => facts.filter(fact => fact.startsWith("Business: ")), [old, now] = [lines(before), lines(after)], text = (facts: string[]) => wordsOf(facts.map(fact => fact.replace(/^Business: [^:]+: /, "")).join(" "));
    const same = text(old.filter(fact => now.includes(fact)));
    return new Set([...text([...old.filter(fact => !now.includes(fact)), ...now.filter(fact => !old.includes(fact))])].filter(word => !same.has(word)));
}
