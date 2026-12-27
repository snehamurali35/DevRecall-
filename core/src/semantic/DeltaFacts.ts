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
const GETTER = /(?:^|\.)(?:get|is|has)[A-Z]\w*$/;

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
const ruleOf = (decision: Intent) => (decision.requirement ?? decision.reason).replace(/\s*Reason: .*$/s, "").replace(/,? so that\b.*$/s, "").replace(/; with .+? it (?:calls|returns|throws|does|makes) .*$/s, "").replace(/^[\w$.]+#\w+(?= must\b)/, "");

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
    const relevant = decisions.filter(decision => !statementKept(decision, subject, before, after));
    for (const part of [...parts, ...[...names].filter(name => !together.has(name)).map(name => [name])]) {
        const known = relevant.some(decision => { const rule = ruleOf(decision); return concern({ requirement: rule, reason: rule, dataKeys: decision.dataKeys }, new Set(part)) > 0 || !silentAbout({ requirement: rule, reason: "" }, part); });
        for (const name of part) (known ? decided : open).add(name);
    }
    for (const name of decided) open.delete(name);
    return { open, decided };
}

/**
 * True when the decision names a constant, such as ActionType.FRIDGE_REPORT, and every statement with it is the same, in the same place.
 * The same call with another constant next to it is another statement.
 */
export function statementKept(decision: Intent, subject: ReturnType<typeof changeSubject>, before: readonly string[], after: readonly string[]): boolean {
    const rule = ruleOf(decision), constants = [...new Set(rule.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|(?<=\b[A-Z][\w$]*\.)[A-Z][A-Z0-9_]+\b/g) ?? [])];
    if (!constants.length || ORDER.test(rule.replace(/[\w$]+(?:\.[\w$]+)+/g, "")) || ![before, after].every(facts => facts.includes(BUSINESS_COMPLETE))) return false;
    const [old, now] = [before, after].map(facts => facts.filter(fact => fact.startsWith("Business: "))) as [string[], string[]], equal = (keep: (fact: string) => boolean) => old.filter(keep).join("\n") === now.filter(keep).join("\n");
    const has = (fact: string) => constants.some(name => new RegExp("\\b" + name + "\\b").test(fact)), callee = (fact: string) => /^Business: Invocation: ([\w$.]+)\(/.exec(fact)?.[1];
    const own = new Set(old.filter(has).flatMap(fact => callee(fact) ?? []));
    // Returns, exceptions, loops and assignments decide whether it is reached and what it acts on.
    if (!constants.every(name => old.some(fact => new RegExp("\\b" + name + "\\b").test(fact))) || old.some(fact => has(fact) && /\bloop\b/.test(fact)) || !own.size || !equal(has) || !equal(fact => !/^Business: (?:Guard|Invocation): /.test(fact))) return false;
    const other = [...old.filter(fact => !now.includes(fact)), ...now.filter(fact => !old.includes(fact))].filter(fact => fact.startsWith("Business: Invocation: "));
    if (other.some(fact => { const call = callee(fact); return !(call && own.has(call)) && !/\.(?:equals|(?:get|is|has)[A-Z]\w*)\([^()]*\)(?: \[|$)/.test(fact); })) return false;
    const rest = (facts: string[]) => facts.slice(facts.map(has).lastIndexOf(true)).join("\n");
    // What stands in the statement or its condition is the same there. Elsewhere it belongs to another statement.
    const kept = old.filter(has).join("\n"), names = new Set([...subject.names].filter(name => !kept.includes(name)));
    if (/\b(?:start|begin|beginning)\b/i.test(rule) || /\b(?:end|last|finally)\b/i.test(rule) && rest(old) !== rest(now)) return false;
    return !concern(decision, names) && silentAbout(decision, names);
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
