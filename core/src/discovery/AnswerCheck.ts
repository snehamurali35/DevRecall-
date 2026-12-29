import type { RawAnswer } from "../ai/RawResponseSchema.js";
import { limitsIn } from "../semantic/AnalysisSandbox.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { ProbedMethod } from "./DiscoveryService.js";
import type { MethodCase } from "./MethodCases.js";

/**
 * A question can name exact values and still be wrong: "free from weight 21" when both versions charge there. Whatever a rule
 * says about inputs the method was run on is compared with those runs. Wording this cannot read is left alone, never refused.
 */

/** The reason behind a rule is not part of what is tested. */
const REASON = /\.?\s+Reason: .*$|,?\s*\b(?:so that|because|in order to|ensuring|allowing|to ensure)\b.*$|,\s+as\b.*$/is;

type Demand = { returned?: string; threw?: string; set?: { name: string; value: string } };
type Claim = { demand: Demand; negated: boolean };

const LITERAL = String.raw`("[^"]*"|-?\d+(?:\.\d+)?|true|false|null)(?![\w.(])`;
const stem = (word: string) => word.toLowerCase().slice(0, Math.max(3, word.length - 2));
/** customer.getAge() is spoken of as "age". */
const spoken = (input: string) => (input.replace(/\(.*?\)/g, "").split(".").pop() ?? "").replace(/^(?:get|is|has)(?=[A-Z])/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(" ").pop() ?? "";
const same = (a: string, b: string) => a === b || a !== "" && b !== "" && Math.abs(Number(a) - Number(b)) < 1e-6;

/** "a.getX() = 1, name = "x"" as names and values. */
export const inputValues = (inputs: string) => new Map([...inputs.matchAll(/([A-Za-z_$][^=,"]*(?:\([^)]*\)[^=,"]*)*?) = ("[^"]*"|[^,]+)/g)].map(m => [m[1].trim(), m[2].trim()] as const));

/** Whether the change made a difference for these inputs; undefined when the earlier version was not run on them. */
export const affected = (item: MethodCase | undefined) => item?.before === undefined ? undefined : item.before !== item.result;

function demandOf(text: string): Demand | undefined {
    const returned = new RegExp(String.raw`\breturns?\s+` + LITERAL, "i").exec(text)?.[1], threw = /\bthrows?\s+(?:an?\s+|new\s+)?([A-Z]\w*)/.exec(text)?.[1];
    // returns "hours * rate" quotes code and not a text.
    if (returned !== undefined && /^".*(?:[()*+/<>=&|]| - |\w\.\w).*"$/.test(returned)) return undefined;
    if (returned !== undefined) return { returned: returned.toLowerCase() };
    if (threw) return { threw };
    const set = new RegExp(String.raw`\bset (?:the )?(\w+)(?: \w+)? to ` + LITERAL, "i").exec(text);
    return set ? { set: { name: set[1].toLowerCase(), value: set[2] } } : undefined;
}

function meets(result: string, { returned, threw, set }: Demand): boolean | undefined {
    if (threw) return new RegExp(`\\bthrows ${threw}\\b`).test(result);
    if (returned !== undefined) {
        if (/^throws /.test(result)) return false;
        const now = new RegExp(String.raw`^returns ` + LITERAL).exec(result)?.[1];
        return now === undefined ? undefined : same(now.toLowerCase(), returned);
    }
    const written = [...result.matchAll(/\.set(\w+)\(([^()]*)\)/g)].find(m => m[1].toLowerCase() === set!.name)?.[2];
    return written === undefined || !Number.isFinite(Number(written)) ? undefined : same(written, set!.value);
}

/** What a rule demands for these inputs. Undefined when it says nothing about them, or in words that are not understood. */
function claimsAt(requirement: string, values: Map<string, string>, inputFor?: (n: number) => string | undefined): Claim[] {
    const obeys = (v: number, { op, n }: { op: string; n: number }) => op === ">=" ? v >= n : op === ">" ? v > n : op === "<" ? v < n : op === "<=" ? v <= n : v === n;
    return requirement.replace(REASON, "").split(/(?:,|;|\band\b|\bbut\b)\s+(?=(?:must\s+|then\s+)*(?:not\s+)?(?:return|throw|call|charge|set)s?\b)/i).flatMap((clause): Claim[] => {
        const demand = demandOf(clause);
        if (!demand || /\b(?:not|never|unless|except|otherwise)\b/i.test(clause)) return [];
        // "when reserving" says no more than the name of the method does.
        const rest = clause.replace(/\b(?:returns?|throws?|to)\s+("[^"]*"|-?\d+(?:\.\d+)?|true|false|null|[A-Z]\w*)/i, " ").replace(/\b(?:when|while)\s+\w+ing\b\.?\s*$/i, "").replace(/\S+#\S+/g, " ");
        const only = /\bonly\b/i.test(rest), limits = limitsIn(rest);
        if (!limits.length) {
            const exact = /(?:\b(?:aged?|at|of|is|exactly|with|for)\s+|=\s*)(-?\d+(?:\.\d+)?)(?![\w.])/i.exec(rest);
            if (exact) limits.push({ op: "=", n: Number(exact[1]) });
        }
        if (!limits.length) return /\b(?:when|if|for|with|where|only|those|from|until|after|before|at|in case)\b|\d/i.test(rest) ? [] : [{ demand, negated: false }];
        if ((rest.match(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g) ?? []).length > limits.length) return [];
        const numeric = [...values].filter(([, value]) => Number.isFinite(Number(value))), words = rest.toLowerCase();
        const named = numeric.map(([name, value]) => ({ value, at: words.search(new RegExp(`\\b${stem(spoken(name)).replace(/\W/g, "")}`)) })).filter(item => item.at >= 0).sort((a, b) => a.at - b.at);
        // "orders of 50 or more" names no input, but only the total was tried around 50.
        const guessed = named.length || limits.length !== 1 ? undefined : values.get(inputFor?.(limits[0].n) ?? "");
        const subjects = guessed !== undefined ? [{ value: guessed, at: 0 }] : named.length ? named : numeric.length === 1 && values.size === 1 ? [{ value: numeric[0][1], at: 0 }] : [];
        limits.sort((a, b) => words.indexOf(String(a.n)) - words.indexOf(String(b.n)));
        if (!subjects.length || subjects.length !== 1 && subjects.length !== limits.length) return [];
        // A second condition in words ("and the customer is a member") would make the rule narrower than it looks here.
        if (/\b(?:if|when|where|unless|who|that)\b/i.test(rest) && subjects.length === 1 && /\band\b/i.test(rest.replace(/\band (?:more|above|over|higher|up|older|less|below|under|younger|fewer)\b/gi, ""))) return [];
        const covered = limits.every((limit, i) => obeys(Number((subjects.length === 1 ? subjects[0] : subjects[i]).value), limit));
        return covered ? [{ demand, negated: false }] : only ? [{ demand, negated: true }] : [];
    });
}

const breaks = (result: string, { demand, negated }: Claim) => meets(result, demand) === negated;
const calls = (text: string) => [...text.matchAll(/([\w$]+\.[\w$]+)\s*\(/g)].map(m => m[1]);

/** The outcome an answer stands for, comparable with that of another answer. */
function outcome(option: RawAnswer, withCase: boolean): string | undefined {
    const text = withCase && option.expected ? option.expected : option.requirement ?? "";
    if (/\b(?:not|never|without|no)\b/i.test(text)) return undefined;
    const demand = withCase && option.expected ? demandOf(text) : undefined;
    if (demand?.returned !== undefined || demand?.threw) return JSON.stringify([demand.returned, demand.threw]);
    const list = text === option.expected ? [...text.matchAll(/([\w$]+\.[\w$]+)\s*(\([^()]*\))/g)].map(m => m[1] + (/^\([-\d., ]+\)$/.test(m[2]) ? m[2] : "")) : calls(text);
    return list.length > 1 || list.length && text === option.expected ? list.join(" > ") : undefined;
}

const bare = (option: RawAnswer) => (option.requirement ?? "").replace(REASON, "").toLowerCase().replace(/[^a-z0-9<>=+*/-]+/g, " ").trim();
const short = (text: string) => text.length <= 120 ? text : text.slice(0, 119) + "…";

/** Which version an answer keeps: what the model says, or what its expected outcome shows. */
export function versionOf(given: unknown, expected: string | undefined, example: MethodCase): "earlier" | "current" | undefined {
    if (given === "earlier" || given === "current") return given;
    if (given !== undefined) return undefined;
    // Arguments may be abbreviated, as long as they are not what differs.
    const full = (text?: string) => (text ?? "").replace(/[^\w.]+/g, " ").trim().toLowerCase(), plain = (text?: string) => full((text ?? "").replace(/\([^()]*\)/g, ""));
    const same = plain(example.before) === plain(example.result) ? full : plain;
    return same(expected) === same(example.before) ? "earlier" : same(expected) === same(example.result) ? "current" : undefined;
}

/**
 * After a change the two answers are known: the behavior before and the behavior now. An answer that is said to keep one of
 * them must describe it. "Approve before reimbursing" is no rule for a version that did not reimburse at all in that case.
 */
export function mismatched(options: RawAnswer[], example: MethodCase, changes: string[]): string | undefined {
    const results = { earlier: example.before!, current: example.result }, missing = (["earlier", "current"] as const).filter(version => !options.some(option => option.version === version));
    if (missing.length) {
        return `no answer keeps the ${missing.join(" or the ")} behavior. With ${short(example.inputs)} the earlier version ${short(results.earlier)}, and the current version ${short(results.current)}. ` +
            'Write one answer with version "earlier" and one with version "current", each with a rule that describes that behavior';
    }
    const callsIn = (text: string) => calls(text).filter(call => !/\.(?:get|is|has)[A-Z]/.test(call)), known = [...new Set([...callsIn(results.earlier), ...callsIn(results.current)])];
    const condition = changes.map(text => /^Boolean value changed: [^:]+: (.+) → (.+)$/.exec(text)).find(Boolean), code = (text: string) => text.replace(/[`\s]/g, "");
    for (const option of options) {
        if (!option.version) continue;
        const rule = (option.requirement ?? "").replace(REASON, ""), result = results[option.version], done = callsIn(result);
        const wrong = (why: string) => `the requirement of "${option.label}" does not describe the ${option.version} behavior: ${why}. With ${short(example.inputs)} the ${option.version} version ${short(result)}. Write a rule that says this`;
        const refused = [...rule.matchAll(/\b(?:not|never|without)\s+(?:be\s+)?(?:call(?:ing)?\s+)?([\w$]+\.[\w$]+)/gi)].map(m => m[1]).filter(call => known.includes(call));
        const extra = refused.find(call => done.includes(call));
        if (extra) return wrong(`it calls ${extra}`);
        if (!/\b(?:not|never|without|no longer|unless|only after|until)\b/i.test(rule)) {
            const named = known.map(call => ({ call, at: rule.search(new RegExp(`(?<![\\w.])${call.replace(/[.$]/g, "\\$&")}(?!\\w)`)) })).filter(item => item.at >= 0).sort((a, b) => a.at - b.at).map(item => item.call);
            const absent = named.find(call => !done.includes(call));
            if (absent) return wrong(`it does not call ${absent}`);
            const steps = /\bafter\b/i.test(rule) && !/\bbefore\b/i.test(rule) ? named.reverse() : named;
            if (steps.length === 2 && done.indexOf(steps[0]) > done.lastIndexOf(steps[1])) return wrong(`it calls ${steps[1]} before ${steps[0]}`);
        }
        if (condition) {
            const [own, other] = option.version === "earlier" ? [condition[1], condition[2]] : [condition[2], condition[1]];
            if (code(rule).includes(code(other)) && !code(rule).includes(code(own)) && !code(own).includes(code(other))) return wrong(`it does not decide with ${code(other)}`);
        }
    }
    return undefined;
}

/**
 * The developer picks an answer together with its reason, so a reason must not say the opposite of what that version does: "so that
 * orders of 50 or more are free if they weigh over 20", where it charges them. Such a reason is cut off; the rule stays.
 */
export function withoutFalseReason(option: RawAnswer, probed: ProbedMethod): RawAnswer {
    if (!option.version) return option;
    const requirement = option.requirement ?? "", reason = REASON.exec(requirement)?.[0];
    if (!reason) return option;
    const claimed = reason.replace(/^[.,\s]*(?:Reason:|so that|because|in order to|ensuring(?: that)?|allowing|to ensure(?: that)?|as)\s+/i, "");
    if (!falseClaim(claimed, option.version, probed)) return option;
    const rule = requirement.replace(REASON, "").trim();
    return { ...option, requirement: rule, reason: rule };
}

/** "are free" is "return 0". */
const inCodeWords = (text: string) => text.replace(/\b(?:(?:are|is|be|stay|remain)s?\s+(?:always\s+)?(?:delivered\s+|shipped\s+)?free(?:\s+of\s+charge)?|costs?\s+nothing|(?:pay|charge)s?\s+nothing)\b/i, "return 0")
    .replace(/\b(?:always|regardless of \w+)\b/gi, " ").replace(/^(?:yes|no)\b[,:]?\s*/i, "");

/** What a sentence says about one version although the runs show otherwise. Questions, wishes and looks back claim nothing. */
export function falseClaim(text: string, version: "earlier" | "current", probed: ProbedMethod): string | undefined {
    const inputFor = (n: number) => {
        const names = new Set(probed.cases.flatMap(item => [...inputValues(item.inputs)].filter(([, value]) => value !== "" && Math.abs(Number(value) - n) <= 1).map(([name]) => name)));
        return names.size === 1 ? [...names][0] : undefined;
    };
    for (const sentence of text.match(/[^.?!]+(?:[.](?=\S)[^.?!]+)*[.?!]*/g) ?? []) {
        if (sentence.trim().endsWith("?") || /\b(?:earlier|before the change|previous(?:ly)?|used to|formerly|no longer|instead of|you decided)\b/i.test(sentence)) continue;
        for (const run of [...probed.cases, ...probed.trials ?? []]) {
            const result = version === "current" ? run.result : run.before;
            if (result === undefined) continue;
            if (claimsAt(inCodeWords(sentence), inputValues(run.inputs), inputFor).some(claim => breaks(result, claim))) return `with ${short(run.inputs)} the ${version} version ${short(result)}`;
        }
        const example = probed.cases.find(item => affected(item)), done = calls((version === "current" ? example?.result : example?.before) ?? "");
        const other = calls((version === "current" ? example?.before : example?.result) ?? "");
        if (!example || done.length < 2 || /\b(?:not|never|without|must|should|only)\b/i.test(sentence)) continue;
        const at = (call: string) => sentence.indexOf(call), steps = [...new Set([...done, ...other])].filter(call => at(call) >= 0).sort((a, b) => at(a) - at(b));
        if (steps.length === 2) {
            const [first, second] = /\bafter\b/i.test(sentence) && !/\bbefore\b/i.test(sentence) ? [steps[1], steps[0]] : steps;
            if (done.includes(first) && done.includes(second) && done.indexOf(first) > done.lastIndexOf(second)) return `the ${version} version calls ${second} before ${first}`;
        }
        // "Reserve first" is said of the call that comes first.
        const lead = /\b(\w{4,})(?: \w+){0,3} first\b/i.exec(sentence)?.[1].toLowerCase(), verb = (call: string) => stem(call.split(".").pop()!.replace(/([a-z])[A-Z].*$/, "$1"));
        const meant = lead ? done.filter(call => lead.startsWith(verb(call))) : [];
        if (meant.length === 1 && done[0] !== meant[0] && other[0] === meant[0]) return `the ${version} version calls ${done[0]} first`;
    }
    return undefined;
}

/** Why a label would tell the developer something else than what the answer saves. */
export function misleadingLabel(label: string, version: "earlier" | "current", probed: ProbedMethod): string | undefined {
    const runs = [...probed.cases, ...probed.trials ?? []], changed = runs.filter(run => affected(run));
    const verbs = (text = "") => new Set(calls(text).filter(call => !/\.(?:get|is|has|set)[A-Z]/.test(call)));
    // "Stop packing first" is no answer when the question is whether packing is stopped at all.
    const [example] = changed, now = verbs(example?.result), gone = [...verbs(example?.before)].filter(call => !now.has(call) && !changed.some(run => verbs(run.result).has(call)));
    if (gone.length && /\b(?:first|before|after|afterwards|later)\b/i.test(label)) return `it is about an order, but the current version does not call ${gone[0]} at all. Say whether that step is needed`;
    if (version === "earlier" || /\b(?:regardless|whether|also|even|always|never)\b/i.test(label)) return undefined;
    // "Not during an alarm without a valid badge" leaves out that a valid badge does not help either.
    if (new Set(changed.map(run => run.result.replace(/ and makes no calls$/, ""))).size !== 1) return undefined;
    for (const name of new Set(changed.flatMap(run => [...inputValues(run.inputs).keys()]))) {
        const seen = new Set(changed.map(run => inputValues(run.inputs).get(name))), word = spoken(name);
        if (seen.has("true") && seen.has("false") && word.length > 2 && new RegExp(`\\b(?:with|without|if|when|unless|only|for|in)\\b.*\\b${stem(word)}`, "i").test(label)) {
            return `it is limited to one value of ${name}, but the current version does the same with ${name} = true and with ${name} = false. Leave ${name} out`;
        }
    }
    return undefined;
}

/** Two questions that offer the same outcomes are one decision in other words. */
export function sameDecision(a: { options: RawAnswer[]; example: boolean }, b: { options: RawAnswer[]; example: boolean }): boolean {
    const rules = [a, b].map(({ options }) => options.map(bare).sort().join("|"));
    if (rules[0] === rules[1]) return true;
    const all = [a, b].map(({ options, example }) => options.map(option => outcome(option, example)?.replace(/\([^()]*\)/g, "")).sort());
    return all.every(list => list.every(Boolean)) && all[0].join("|") === all[1].join("|") && all[0].some(text => text!.includes(" > "));
}

const FILLER = new Set(["must", "call", "the", "and", "that", "this", "with", "has", "have", "been", "its", "for", "from", "are", "proceed", "then", "get", "is", "it", "to", "of", "in", "be", "an", "on", "by", "as", "before", "after"]);
/** Words that turn a rule into another one. */
const TURNS = /^(?:not|never|no|only|unless|without|or|than|least|most|every|each|all|both|otherwise|true|false|null|\d+)$/;
const stems = (text: string) => new Set((text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z]+|\d+/g) ?? []).filter(word => word.length > 1 && !FILLER.has(word))
    .map(word => TURNS.test(word) ? word : word.replace(/(?:ing|ed|es|s)$/, "").replace(/e$/, "").slice(0, 5)).filter(word => !FILLER.has(word)));
const share = (a: Set<string>, b: Set<string>) => [...a].filter(word => b.has(word)).length / Math.max(1, new Set([...a, ...b]).size);
/** "a before b" and "b after a": what comes first, and what follows. */
const order = (text: string) => { const m = /^(.*?)\b(before|after)\b([^.?!;,]*(?:\.\w[^.?!;,]*)*)/i.exec(text); return m && (/before/i.test(m[2]) ? [stems(m[1]), stems(m[3])] : [stems(m[3]), stems(m[1])]); };
const bareRule = (text: string) => text.replace(/\s*Reason: .*$/s, "").replace(/,? so that\b.*$/s, "").replace(/,? (?:in order )?to (?:ensure|make sure|guarantee|prevent|avoid)\b.*$/s, "").replace(/^\S+#\w+\s+/, "").replace(/`/g, "").replace(/\bwhen\b/gi, "if");

/** "Immediately after" would forbid a harmless line in between. What counts is the order. */
export const orderOnly = (text: string) => text.replace(/\b(?:immediately|directly|right|straight|instantly)\s+(after|before)\b/gi, "$1");

/** The accepted decision that already says this. Only close wording counts: "refund only if" is not "refund if", and 24 is not 48. */
export function decidedAlready(rule: string, decided: string[]): string | undefined {
    const own = bareRule(rule), words = stems(own), turns = (set: Set<string>) => [...set].filter(word => TURNS.test(word)).sort().join();
    // Rules for two cases can be alike in every word but the constant that is what they are about.
    const constants = (text: string) => [...new Set(text.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g) ?? [])].sort().join(), named = constants(own);
    return decided.find(text => {
        const other = bareRule(text), theirs = stems(other), [a, b] = [order(own), order(other)];
        if (named && constants(other) && constants(other) !== named) return false;
        if (turns(words) !== turns(theirs) || !a !== !b) return false;
        return a && b ? a.every((side, i) => share(side, b[i]) >= 0.5) && share(words, theirs) >= 0.7 : share(words, theirs) >= 0.8;
    });
}

/** Whether the rules speak of this code already: of every constant in it, or of its condition. */
export function answers(detail: string, rules: string[]): boolean {
    const flat = (text: string) => text.replace(/\s+/g, "").replace(/'/g, '"'), words = [...new Set(detail.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g) ?? [])], condition = /^\s*(?:else )?if \((.+?)\)\s*(?:\{|$)/s.exec(detail)?.[1];
    return words.length ? words.every(word => rules.some(rule => new RegExp(`\\b${word}\\b`).test(rule))) : condition !== undefined && condition.length > 8 && rules.some(rule => flat(rule).includes(flat(condition)));
}

/** Two answers that ask the code for the same, perhaps for another reason. Another limit, operator or name makes it another behavior. */
export function sameBehavior(a: string, b: string): boolean {
    const exact = (text: string) => (bareRule(text).match(/[<>]=?|[=!]=|\b[A-Z][A-Z0-9_]{2,}\b|\b\w+(?:\.\w+)+|\bbefore\b|\bafter\b/g) ?? []).sort().join();
    return bareRule(a) === bareRule(b) || exact(a) === exact(b) && decidedAlready(a, [b]) !== undefined;
}

const COMPARED = /([\w$.]+(?:\([^()]*\))?)\s*(<=|>=|<|>)\s*([\w$.]+(?:\([^()]*\))?)/g;
const MIRROR: Record<string, string> = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" }, OTHER_SIDE: Record<string, string> = { "<": ">=", ">=": "<", ">": "<=", "<=": ">" };
/** "Only if time > lastScan" for code that returns when "time < lastScan": at the same time both differ. The code has the last word on what it does. */
export function otherLimit(rule: string, code: string): string | undefined {
    const spoken = rule.replace(/ is (?:equal to or greater than|greater than or equal to|at least) /g, " >= ").replace(/ is (?:equal to or less than|less than or equal to|at most) /g, " <= ").replace(/ is (?:greater|more|higher|later) than /g, " > ").replace(/ is (?:less|lower|earlier|smaller) than /g, " < ");
    const written = [...code.matchAll(COMPARED)].flatMap(([text, a, op, b]) => [{ text, a, op: op!, b }, { text, a: b, op: MIRROR[op!]!, b: a }]);
    for (const [, a, op, b] of spoken.matchAll(COMPARED)) {
        const same = written.filter(item => item.a === a && item.b === b);
        if (same.length && !same.some(item => item.op === op || OTHER_SIDE[item.op] === op)) return same[0]!.text;
    }
    return undefined;
}

/** The earlier rule with "for every appointment" behind it is still the earlier rule. Where it loses a condition or applies regardless of one, it is a new one. */
export function restates(rule: string, earlier: string): boolean {
    if (/\b(?:regardless|whatever|even)\b/i.test(rule)) return false;
    const bare = rule.replace(/, when \S+(?: \S+){0,2} is (?:true|false)(?: and .+)?$/, "").replace(/,? for (?:every|each|all|any) \w+/gi, ""), words = stems(bareRule(bare));
    return Boolean(decidedAlready(bare, [earlier])) && [...stems(bareRule(earlier))].every(word => words.has(word));
}

/** The other decision about the call this rule demands, when the earlier one does not speak of that call. */
export function belongsTo(rule: string, earlier: string, decided: string[]): string | undefined {
    const demanded = (text: string) => /^\S+#\w+\s+must (?:not |never |only )?call ([\w$.]+)/.exec(text.replace(/`/g, ""))?.[1], call = demanded(rule);
    return call && !bareRule(earlier).includes(call) ? decided.find(text => demanded(text) === call) : undefined;
}

/** The question asks why a comes before b, the answer speaks of another order. */
export function otherOrder(question: string, rule: string): boolean {
    const [asked, given] = [order(question.split(/(?<=[.?!])\s+/).find(part => /\b(?:before|after)\b/i.test(part)) ?? ""), order(bareRule(rule))];
    return Boolean(asked && given && asked.some((side, i) => ![...side].some(word => given[i].has(word))));
}

/** Why the question or one of its rules contradicts what the method was seen to do; undefined when nothing does. */
export function untrue(question: string, options: RawAnswer[], example: MethodCase | undefined, earlier: boolean, probed: ProbedMethod, method: MethodFacts, anchor: string): string | undefined {
    const all = [question, ...options.map(option => `${option.label} ${option.requirement}`)].join(" ");
    const changed = probed.cases.flatMap((item, i) => affected(item) ? [`${anchor}.C${i + 1}`] : []);
    if (example && earlier && affected(example) === false && changed.length) {
        return `with ${example.inputs} the method does the same as before the change, so the earlier decision already answers it. Ask about a case the change affects: ${changed.slice(0, 3).join(", ")}`;
    }
    if (example) {
        const values = inputValues(example.inputs), numbers = [...values.values()].filter(value => Number.isFinite(Number(value)));
        const constants = probed.constants.flatMap(text => { const m = /: ([\w.$]+) = (-?\d+(?:\.\d+)?)$/.exec(text); return m ? [`${m[1]} = ${m[2]}`] : []; });
        const boundary = /\b(?:exactly|precisely|equal to|right)\b[^.?!]{0,30}\b(?:threshold|limit|minimum|maximum|boundary)\b|\bat (?:the )?(?:\w+ )?(?:threshold|limit|boundary)\b/i.exec(all);
        if (boundary && numbers.length && constants.length && !constants.some(text => numbers.some(value => same(value, text.split(" = ")[1])))) {
            return `it says "${boundary[0]}", but the case has ${example.inputs} and ${constants[0]}. Write the numbers, and say whether the case is above or below the limit`;
        }
        for (const option of options) {
            const wrong = option.expected && claimsAt(option.requirement ?? "", values).find(claim => breaks(option.expected!, claim));
            if (wrong) return `the requirement of "${option.label}" gives another outcome with ${example.inputs} than its expected "${option.expected}"`;
        }
    }
    const outcomes = options.map(option => outcome(option, example !== undefined));
    if (outcomes.every(Boolean) && new Set(outcomes).size === 1) {
        return `all answers lead to the same outcome${example ? ` with ${example.inputs}` : ""}, so there is nothing to decide. The answers must differ in what the method does, for example the earlier and the current result`;
    }
    // An answer may differ from the code in the case it is about. Elsewhere a rule that no version ever followed is a mistake of the model.
    const about = example ? inputValues(example.inputs) : new Map<string, string>();
    for (const option of options) for (const run of [...probed.cases, ...probed.trials ?? []]) {
        const values = inputValues(run.inputs);
        if (example && (run.inputs === example.inputs || !claimsAt(option.requirement ?? "", values).length)) continue;
        // The same limit value with other inputs is still the case the question is about.
        const number: string[] = (option.requirement ?? "").match(/\d+(?:\.\d+)?/g) ?? [];
        if ([...values].some(([name, value]) => about.get(name) === value && number.includes(value))) continue;
        const wrong = claimsAt(option.requirement ?? "", values).find(claim => breaks(run.result, claim) && (run.before === undefined || breaks(run.before, claim)));
        if (wrong) {
            return `the requirement of "${option.label}" is not true for ${method.methodName}: with ${run.inputs} it ${run.result}${run.before !== undefined && run.before !== run.result ? `, and before the change it ${run.before}` : ""}. Name the condition under which the rule applies`;
        }
    }
    return undefined;
}

/** "build the award ID using the user ID" when the code builds awardId from other values. Undefined when that cannot be read from the code. */
export function madeFromOther(rule: string, code: string): string | undefined {
    const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
    const said = /\b(?:generat|build|creat|construct|compos|comput|calculat|deriv|form)\w*\s+(?:(?:the|an?|each|its|unique)\s+)*(.{2,40}?)\s+(?:using|from|with|out of|based on)\s+(.+)$/i.exec(rule.replace(/\s*Reason: .*$/s, "").replace(/,?\s+(?:to|so that|in order|because|which|only if|if|when)\s.*$/s, ""));
    if (!said) return undefined;
    const values = new Map([...code.matchAll(/\b([a-z]\w*)\s*=\s*([^=;][^;]*);/g)].map(match => [match[1]!, match[2]!] as const)), name = [...values.keys()].find(key => compact(key) === compact(said[1]!));
    if (!name) return undefined;
    let made = values.get(name)!;
    // A value may come through another variable. What a helper makes of its arguments is not visible here.
    for (let i = 0; i < 3; i++) made += " " + (made.match(/[a-z]\w*/g) ?? []).filter(key => key !== name && values.has(key) && !made.includes(values.get(key)!)).map(key => values.get(key)).join(" ");
    if (/\w\([^)]/.test(made.replace(/"(?:[^"\\]|\\.)*"/g, ""))) return undefined;
    const names = [...new Set(code.match(/[A-Za-z_]\w*/g) ?? [])].map(compact), wrong = said[2]!.split(/,|\band\b/).map(part => part.replace(/^\s*(?:the|an?|its)\s+/i, "").trim()).find(part => compact(part).length > 2 && names.includes(compact(part)) && !compact(made).includes(compact(part)));
    return wrong && `${name} is not made from ${wrong}, but as ${values.get(name)!.replace(/\s+/g, " ").slice(0, 160)}`;
}
