import type { MethodFacts } from "../models/Analysis.js";
import type { Decision, DecisionDependency, DecisionLink, DecisionScope, GovernedStep } from "../models/Decision.js";
import { exact, GETTER, namedCode, ruleOf } from "./DeltaFacts.js";

/**
 * Which part of a method a decision governs. Three rewards in one method are three decisions, so a method is read as steps:
 * something it does, all conditions on the way there, and the statements its values come from. Names of local variables and the
 * way an early return is written make no difference.
 */
interface Step extends GovernedStep {
    /** The statement and its conditions as written, to find what a question or a rule speaks of. */
    raw: string;
    rawWhen: string;
    rawFeeds?: string[];
    /** Only the conditions around it, without earlier returns. */
    rawOwn: string;
}

export interface MethodSteps {
    steps: Step[];
    /** Conditions with nothing recorded inside, such as "if (x) continue;". */
    loose: string[];
    /** All calls in their order, as written. */
    calls: string[];
    /** False when a statement is missing or hidden: then nothing can be concluded from what is the same. */
    complete: boolean;
}

const MAX_TEXT = 1200;
const HIDDEN = /REDACTED_LITERAL|<literal>/;
const CONSTANT_NAME = /^(?:\w+\.)*[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const calleeOf = (code: string) => /^([\w$.]+)\(/.exec(code)?.[1];
/** Does nothing by itself: a getter, a comparison, a calculation. */
const passive = (code: string) => { const callee = calleeOf(code); return callee === undefined || GETTER.test(callee) || /(?:^|\.)(?:size|contains\w*|equals\w*|compareTo|isEmpty|length|min|max|abs)$/.test(callee) || /\)\.equals\w*\([^()]*\)$/.test(code); };
const OPPOSITE: Record<string, string> = { "==": "!=", "!=": "==", "<": ">=", ">=": "<", ">": "<=", "<=": ">" };
/** "!(a != b)" is "a == b": the way a condition is written makes no difference. */
const flipped = (condition: string) => {
    const found = [...condition.replace(/"(?:[^"\\]|\\.)*"/g, text => "_".repeat(text.length)).matchAll(/ (==|!=|<=|>=|<|>) /g)];
    return found.length === 1 && !/&&|\|\||[?!]|->/.test(condition.replace(/!=/g, "")) ? condition.slice(0, found[0]!.index) + ` ${OPPOSITE[found[0]![1]!]} ` + condition.slice(found[0]!.index + found[0]![0].length) : undefined;
};
const negated = (condition: string): string => flipped(condition) ?? (/^!/.test(condition) && parts(condition, "&&").length === 1 && parts(condition, "||").length === 1 ? condition.slice(1).replace(/^\((.*)\)$/s, "$1") : `!(${condition})`);

/** Splits at an operator outside of brackets and texts. */
function parts(condition: string, operator: "&&" | "||"): string[] {
    const found: string[] = [];
    let depth = 0, quoted = false, from = 0;
    for (let i = 0; i < condition.length; i++) {
        const c = condition[i];
        if (c === "\"" && condition[i - 1] !== "\\") quoted = !quoted;
        else if (quoted) continue;
        else if (c === "(") depth++;
        else if (c === ")") depth--;
        else if (!depth && condition.startsWith(operator, i)) { found.push(condition.slice(from, i).trim()); from = i + 2; }
    }
    return [...found, condition.slice(from).trim()];
}
/** Conditions that all hold: "a && b" is two of them, and so is "not (a or b)". */
const holding = (condition: string): string[] => {
    if (parts(condition, "||").length > 1) return [condition];
    const inner = /^!\((.*)\)$/s.exec(condition)?.[1], either = inner ? parts(inner, "||") : [], both = inner && parts(condition, "&&").length === 1 && either.length === 1 ? parts(inner, "&&") : [];
    if (both.length > 1) return [both.map(negated).join(" || ")];
    return either.length > 1 && parts(inner!, "&&").length === 1 ? either.map(negated) : parts(condition, "&&");
};

/** What identifies a step when its condition or its values change: awards.add(ActionType.FRIDGE_FILLED) is not any awards.add(...). */
function keyOf(kind: string, code: string): string {
    if (kind === "Assignment") return "sets " + (/^([\w$.]+)/.exec(code)?.[1] ?? code);
    if (kind === "Throw") return "throws " + (/new ([\w$.]+)/.exec(code)?.[1] ?? code);
    if (kind === "Return") return "returns " + (/^(?:"[^"]*"|[\w$.]+)$/.test(code) ? code : calleeOf(code) ?? "a value");
    const callee = calleeOf(code) ?? code, constant = code.slice(callee.length).match(/\b(?:[A-Z]\w*\.)?[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[A-Z]\w*\.[A-Z][A-Z0-9_]*\b|"[^"]+"/)?.[0];
    return constant && code.slice(callee.length + 1).startsWith(constant) ? `${callee}(${constant}` : callee + "(";
}

export function stepsOf(method: MethodFacts): MethodSteps {
    const lines = method.behaviorWithValues ?? method.behaviorFacts ?? [], constants = (method.constants ?? []).filter(use => use.value !== null);
    const read = lines.flatMap(line => { const m = /^([^:]+): (.*?)(?: \[inside (.*)\])?$/s.exec(line); return m ? [{ kind: m[1]!, code: m[2]!, inside: (m[3] ?? "").split(/ > (?=(?:if |else |loop|catch|finally|try|switch|case)\b)/).filter(Boolean) }] : []; });
    const assigned = new Set(read.flatMap(({ kind, code }) => kind === "Assignment" ? /^([\w$]+) /.exec(code)?.[1] ?? [] : [])), named = new Map<string, string>(), counters = new Set(read.flatMap(({ kind, code, inside }) => kind === "Local initialization" && inside.includes("loop") && /^[\w$]+ = -?\d+$/.test(code) ? /^[\w$]+/.exec(code)![0] : []));
    let tooLong = false;
    const replace = (text: string, name: string, value: string) => text.replace(/"(?:[^"\\]|\\.)*"|[^"]+/g, part => part.startsWith("\"") ? part : part.replace(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$(])`, "g"), () => value));
    const whole = (text: string) => {
        for (const [name, value] of [...named].reverse()) { text = replace(text, name, value); if (text.length > MAX_TEXT) { tooLong = true; return text.slice(0, MAX_TEXT); } }
        for (const { name, value } of constants) text = replace(text, name, `${name}=${value}`);
        return text;
    };
    const steps: Step[] = [], loose: string[] = [], calls: string[] = [], exits: { conditions: string[]; raw: string }[] = [], feeding: { target: string; text: string; raw?: string; /** How many steps came before it; a loop comes back to it. */ at?: number }[] = [];
    let caught = "exception";
    for (const { kind, code, inside } of read) {
        if (kind === "Catch") { caught = /^[\w$.| ]+/.exec(code)?.[0].trim() ?? caught; loose.push("catch " + caught); continue; }
        if (kind === "Switch selector" || kind === "Switch case" || kind === "Loop condition") { loose.push(`${kind}: ${whole(code)}`); continue; }
        if (kind === "Guard") { if (!read.some(other => other.inside.some(part => part === "if " + code || part === "else " + code))) loose.push(whole(code)); continue; }
        const around = inside.flatMap(part => part.startsWith("if ") ? holding(whole(part.slice(3))) : part.startsWith("else ") ? holding(negated(whole(part.slice(5)))) : [part === "catch" ? "catch " + caught : part]);
        if (kind === "Local initialization") {
            const [, name, value] = /^([\w$]+) = (.*)$/s.exec(code) ?? [];
            if (!name) continue;
            // A value that changes later, or an object that is filled step by step, is more than its first value.
            if (assigned.has(name) || counters.has(name) || value!.startsWith("new ") || named.has(name)) feeding.push({ target: name, text: `${name} = ${whole(value!)}` + (around.length ? ` when ${around.join(" and ")}` : "") });
            else named.set(name, /^[\w$.]+(?:\([^()]*\))?$|^"[^"]*"$|^-?[\d.]+$/.test(whole(value!)) ? whole(value!) : `(${whole(value!)})`);
            continue;
        }
        if (kind === "Invocation") calls.push(code);
        if (kind === "Assignment") feeding.push({ target: /^([\w$]+)/.exec(code)?.[1] ?? "", text: whole(code) + (around.length ? ` when ${around.join(" and ")}` : ""), raw: code });
        if (kind !== "Invocation" && kind !== "Return" && kind !== "Throw" && kind !== "Assignment") continue;
        if (kind === "Assignment" && /^[\w$]+ /.test(code) && !code.startsWith("this.") && read.some(other => other.kind === "Local initialization" && other.code.startsWith(/^[\w$]+/.exec(code)![0] + " = "))) continue;
        // "return badRequest()" is one step, not two.
        if (kind === "Invocation" && steps.at(-1)?.raw === code && /^(?:return|throw) /.test(steps.at(-1)!.action)) continue;
        if (kind === "Invocation" && passive(code)) { if (/^[\w$]+\.set/.test(code)) feeding.push({ target: code.split(".")[0]!, text: whole(code) }); else continue; }
        if (code === "void" && !around.length) continue;
        const when = [...new Set([...exits.flatMap(exit => exit.conditions), ...around])].sort();
        steps.push({ key: keyOf(kind, code), action: (kind === "Invocation" ? "" : kind.toLowerCase() + " ") + whole(code), when, raw: code, rawWhen: [...exits.map(exit => exit.raw), ...inside].join(" "), rawOwn: inside.join(" ") });
        if (kind === "Invocation" && /^[a-z][\w$]*\./.test(code)) feeding.push({ ...(inside.includes("loop") ? {} : { at: steps.length }), target: code.split(".")[0]!, text: whole(code) + (around.length ? ` when ${around.join(" and ")}` : "") });
        if (kind === "Return" || kind === "Throw") {
            const own = inside.filter(part => /^(?:if|else) /.test(part));
            if (inside.includes("catch")) exits.push({ conditions: [`no ${caught} caught`], raw: "catch" });
            else if (own.length) exits.push({ conditions: inside.includes("loop") ? [`not left in a loop by ${around.join(" and ")}`] : holding(negated(around.join(" && "))), raw: own.join(" ") });
        }
    }
    // The statements that make up what a step hands over: the setters of a saved item, the additions behind a total.
    const locals = new Set(read.flatMap(({ kind, code }) => kind === "Local initialization" ? /^[\w$]+/.exec(code)?.[0] ?? [] : []));
    for (const [place, step] of steps.entries()) {
        const receiver = calleeOf(step.raw)?.split(".")[0], names = (text: string) => (text.replace(/"[^"]*"/g, "").match(/(?<![\w$.])[a-z_$][\w$]*(?![\w$(])/g) ?? []).filter(name => locals.has(name)), seen = new Set<string>(), feeds: string[] = [], rawFeeds: string[] = [];
        const queue = names([step.action.slice(receiver && locals.has(receiver) ? receiver.length : 0), ...step.when].join(" "));
        for (let name = queue.shift(); name; name = queue.shift()) {
            if (seen.has(name)) continue;
            seen.add(name);
            for (const item of feeding) if (item.target === name && (item.at ?? 0) <= place && !feeds.includes(item.text) && item.text !== step.action) { feeds.push(item.text); if (item.raw) rawFeeds.push(item.raw); queue.push(...names(item.text)); }
        }
        if (feeds.length) [step.feeds, step.rawFeeds] = [feeds, rawFeeds];
    }
    return { steps, loose, calls, complete: method.businessFactsComplete === true && !tooLong };
}

const stored = ({ key, action, when, feeds, raw }: Step, written?: ReturnType<typeof methodText>): GovernedStep => { const line = written && lineIn(written, raw); return { key, action, when, ...(feeds ? { feeds } : {}), ...(line ? { line } : {}) }; };
const flat = (text: string) => text.replace(/\s+/g, "");
/** Four rewards that end up in one returned list are four policies. The list only collects them. */
const collects = (step: GovernedStep, others: readonly GovernedStep[]) => others.some(other => other !== step && step.feeds?.some(text => text === other.action || text.startsWith(other.action + " when ")));

/** Scopes saved before a collecting step was told apart from what it collects. */
export function withoutCollectors(scope: DecisionScope): DecisionScope {
    const collectors = scope.subjects.filter(step => /^return [\w$]+$/.test(step.action) && collects(step, scope.subjects));
    return collectors.length ? { ...scope, subjects: scope.subjects.filter(step => !collectors.includes(step)), collectedIn: [...new Set(collectors.map(step => step.action))] } : scope;
}

/**
 * The steps a rule speaks of. `detail` is the code the question was about: it decides between steps that the rule could mean both,
 * and is all there is for a rule in business words.
 */
export function scopeOf(method: MethodFacts, requirement: string, detail?: string, written?: ReturnType<typeof methodText>): DecisionScope {
    const { steps, complete } = stepsOf(method), rule = ruleOf({ requirement, reason: requirement }), shown = detail ? flat(detail) : "";
    // "a user id that is not null" is no code.
    const code = namedCode(rule).code.map(text => /^[A-Z][A-Z0-9_]+$/.test(text) && steps.map(step => new RegExp(`\\b\\w+\\.${text}\\b`).exec(step.raw)?.[0]).find(Boolean) || text).filter(text => !/^(?:that|which|it|this|value|result) /.test(text)), whole = (rule.match(/[\w$]+(?:\.[\w$]+)*\([^()]*\)/g) ?? []).map(flat);
    const given = (step: Step, text: string) => [step.rawWhen, ...step.when, ...step.feeds ?? [], ...step.rawFeeds ?? []].some(part => exact(text).test(part));
    const inDetail = (step: Step) => shown.length > 3 && (shown.includes(flat(/^[\w$]+$/.test(step.raw) ? step.action : step.raw)) || flat(step.raw).includes(shown) || flat(step.rawWhen).includes(shown) || shown.length > 8 && step.rawFeeds?.some(part => flat(part).includes(shown)));
    // Of several places that do the same, the one meant is the one that shows more of what the rule and the question say.
    const fits = (step: Step) => code.filter(text => exact(text).test(step.raw) || given(step, text)).length + (whole.includes(flat(step.raw)) ? 2 : 0) + (inDetail(step) ? 1 : 0) + (shown.length > 3 && flat(step.rawOwn).includes(shown) ? 1 : 0);
    const best = (places: Step[]) => { const most = Math.max(...places.map(fits)); return places.filter(step => fits(step) === most); };
    const hits = code.map(text => ({ text, does: steps.filter(step => exact(text).test(step.raw)), given: steps.filter(step => given(step, text) || exact(text).test(step.action)) }));
    const chosen = new Set<Step>(), order = /\b(?:before|after|then)\b/.test(rule);
    for (const { text, does } of hits) {
        // "Update only if write returns true" is about the update. The write is its condition.
        if (!does.length || !order && hits.some(other => other.text !== text && other.does.some(step => !does.includes(step) && exact(text).test(step.rawWhen)))) continue;
        // "awards.add" next to FRIDGE_FILLED says nothing about the other awards.
        if (hits.some(other => other.does.length && other.does.length < does.length && other.does.every(step => does.includes(step)))) continue;
        for (const step of best(does)) chosen.add(step);
    }
    // A rule that names only a condition or a value is about what happens with it.
    if (!chosen.size) { const all = [...new Set([...hits.flatMap(hit => hit.given), ...steps.filter(inDetail)])], places = all.filter(step => !collects(step, all)); if (places.length) for (const step of best(places)) chosen.add(step); }
    // Named by the rule itself, a collecting step stays: "must save the order after ...".
    const collectors = [...chosen].filter(step => collects(step, [...chosen]) && !hits.some(hit => hit.does.includes(step)));
    for (const step of [...chosen]) if (collectors.some(other => other.action === step.action)) chosen.delete(step);
    const subjects = steps.filter(step => chosen.has(step)), collected = [...new Set(steps.filter(step => /^return [\w$]+$/.test(step.action) && !chosen.has(step) && collects(step, subjects)).map(step => step.action))], text = subjects.flatMap(step => [step.action, ...step.when, ...step.feeds ?? []]).join("\n");
    // "Until startKey is null" is found by the variable: the condition of a do-while loop is not among the statements.
    const missing = hits.filter(hit => !hit.does.length && !hit.given.length && !(/^[\w$]+ [=!]= null$/.test(hit.text) && exact(hit.text.split(" ")[0]!).test(text))).map(hit => hit.text);
    const unresolved = !complete ? "The analyzer did not read the whole method." : !subjects.length ? "No statement of the method was recognized in the rule." : missing.length ? `Not found in the method: ${missing.join(", ")}` : HIDDEN.test(text) ? "A value in this part is hidden." : undefined;
    const data = (method.dataAccesses ?? []).filter(access => new RegExp(`\\b(?:get|is|has|set)${access.key.split("#").pop()}\\b`, "i").test(text) || new RegExp(`\\b\\w+\\.${access.key.split("#").pop()}\\b(?!\\()`).test(text)).map(access => access.key);
    return { resolved: unresolved === undefined, ...(unresolved ? { unresolved } : {}), subjects: subjects.map(step => stored(step, written)),
        inputs: [...new Set(text.replace(/"[^"]*"/g, "").match(/(?<![\w$.)])[a-z][\w$]*\.(?:get|is|has)[A-Z][\w$]*\(\)/g) ?? [])].slice(0, 12), data: [...new Set(data)].slice(0, 12),
        ...(collected.length ? { collectedIn: collected } : {}),
        others: [...new Set(steps.filter(step => !chosen.has(step) && !collected.includes(step.action)).map(step => step.action.slice(0, 120)))].slice(0, 12) };
}

/** Whether a run of the method did what the decision is about; undefined when that cannot be told. */
export function happens({ subjects }: DecisionScope, result: string): boolean | undefined {
    const step = subjects.length === 1 ? subjects[0]! : undefined;
    if (!step || !calleeOf(step.action) || result.endsWith("…")) return undefined;
    const callee = calleeOf(step.action)!, constant = /\(((?:\w+\.)*[A-Z][A-Z0-9]*_[A-Z0-9_]+)\)$/.exec(step.action)?.[1]?.split(".").pop();
    const called = [...result.matchAll(/([\w$.]+(?:\(\))?(?:\.[\w$]+)*)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)].map(match => ({ name: match[1]!.split(".").pop(), given: match[2]! }));
    return called.some(call => call.name === callee.split(".").pop() && (!constant || new RegExp(`\\b${constant}\\b`).test(call.given)));
}

/** A method in the text of its file; undefined when it is not found. */
export function methodText(code: string | null | undefined, method: MethodFacts | undefined): { text: string; startLine: number; endLine: number } | undefined {
    if (!code || !method) return undefined;
    const lineOf = (at: number) => code.slice(0, at).split("\n").length, far = (match: RegExpExecArray) => Math.abs(lineOf(match.index) - method.lineNumber);
    // Of several methods with this name, the one with the same parameters, then the nearest.
    const types = (/\((.*)\)$/s.exec(method.symbol)?.[1] ?? "").replace(/<[^()]*>/g, "").split(",").map(type => type.trim().split(".").pop()!).filter(Boolean), given = (match: RegExpExecArray) => match[0].slice(match[0].indexOf("(")).replace(/<[^()]*>/g, "");
    const alike = (match: RegExpExecArray) => Number(types.length === (/^\(\s*\)/.test(given(match)) ? 0 : given(match).split(",").length) && types.every(type => given(match).includes(type.replace(/\W/g, ""))));
    const start = [...code.matchAll(new RegExp(`(?<![\\w$.])${method.methodName.replace(/\$/g, "\\$&")}\\s*\\([^;{}]*\\{`, "g"))].filter(match => !/(?:\bnew|\breturn|[.=(,!&|?:])\s*$/.test(code.slice(0, match.index))).sort((a, b) => alike(b) - alike(a) || far(a) - far(b))[0];
    if (!start) return undefined;
    // Brackets in texts and comments do not count.
    const blank = code.replace(/\/\*[^]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, text => text.replace(/[{}]/g, " "));
    let depth = 0;
    for (let at = start.index + start[0].length - 1; at < blank.length; at++) {
        if (blank[at] === "{") depth++;
        else if (blank[at] === "}" && --depth === 0) {
            const lines = code.slice(code.lastIndexOf("\n", start.index) + 1, at + 1).split("\n"), indent = /^\s*/.exec(lines[0]!)![0];
            return { text: lines.map(line => line.startsWith(indent) ? line.slice(indent.length) : line).join("\n").slice(0, 6000), startLine: lineOf(start.index), endLine: lineOf(at) };
        }
    }
    return undefined;
}

/** The line a statement stands in, however it is broken into lines; undefined when it is there twice. */
function lineIn({ text, startLine }: { text: string; startLine: number }, raw: string): number | undefined {
    const at: number[] = [], wanted = flat(raw), packed = [...text].filter((c, i) => /\S/.test(c) && at.push(i)).join(""), found = packed.indexOf(wanted);
    return found < 0 || packed.indexOf(wanted, found + 1) >= 0 ? undefined : startLine + text.slice(0, at[found]).split("\n").length - 1;
}

/** Says for every linked method which part it plays, once the methods around a decision are known. */
export function linkDependencies(decision: Decision): void {
    if (decision.contract && decision.dependencies) decision.contract.links = linksOf(decision.contract.scope, ruleOf(decision), decision.dependencies);
}

function linksOf(scope: DecisionScope, rule: string, dependencies: readonly DecisionDependency[]): DecisionLink[] {
    const actions = scope.subjects.map(step => step.action), does = actions.join(" "), when = scope.subjects.flatMap(step => step.when).join(" "), feeds = scope.subjects.flatMap(step => step.feeds ?? []).join(" ");
    const word = (name: string) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$&")}(?![\\w$])`);
    return dependencies.map(({ file, symbol, relationship, facts }) => {
        const name = symbol.replace(/\(.*$/s, "").split(/[#.]/).pop()!, link = (role: DecisionLink["role"], why: string): DecisionLink => ({ role, file, symbol, why });
        if (relationship.startsWith("constant:") || /^[A-Z][A-Z0-9_]*$/.test(name)) return word(name).test(does + when + feeds) ? link("configuration", `${name} is a value in the governed code`) : link("context", "not used in the governed code");
        if (word(name).test(when)) return link("guard", `the governed code runs depending on ${name}`);
        if (actions.some(action => calleeOf(action)?.split(".").pop() === name)) return link("consumer", `the governed code hands over to ${name}`);
        if (word(name).test(does + feeds)) return link("producer", `${name} supplies a value the governed code uses`);
        for (const fact of facts) {
            const [, mode, property] = /^Data access: (READ|WRITE|READ_WRITE) \S+#([\w$]+) /.exec(fact) ?? [];
            if (!property) continue;
            const says = (prefix: string) => new RegExp(`\\b${prefix}${property}\\b`, "i").test(`${does} ${when} ${feeds}`);
            if (mode !== "READ" && says("(?:get|is|has)")) return link("producer", `it sets ${property}, which the governed code reads`);
            if (mode !== "WRITE" && says("set")) return link("consumer", `it reads ${property}, which the governed code sets`);
        }
        return word(name).test(rule) ? link("consumer", "the decision names it") : link("context", "looked at to understand the decision");
    });
}
