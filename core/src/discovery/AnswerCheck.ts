import type { RawAnswer } from "../ai/RawResponseSchema.js";
import { limitsIn } from "../semantic/AnalysisSandbox.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { ProbedMethod } from "./DiscoveryService.js";
import type { MethodCase } from "./MethodCases.js";

/**
 * A question can name exact values and still be wrong: "free from weight 21" when both versions charge there. Whatever a rule
 * says about inputs the method was run on is compared with those runs. Wording this cannot read is left alone, never refused.
 */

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
function claimsAt(requirement: string, values: Map<string, string>): Claim[] {
    const obeys = (v: number, { op, n }: { op: string; n: number }) => op === ">=" ? v >= n : op === ">" ? v > n : op === "<" ? v < n : op === "<=" ? v <= n : v === n;
    return requirement.replace(/,?\s*\b(?:so that|because|in order to)\b.*$/is, "").split(/(?:,|;|\band\b|\bbut\b)\s+(?=(?:must\s+|then\s+)*(?:not\s+)?(?:return|throw|call|charge|set)s?\b)/i).flatMap((clause): Claim[] => {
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
        const subjects = named.length ? named : numeric.length === 1 && values.size === 1 ? [{ value: numeric[0][1], at: 0 }] : [];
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

/** Two questions that offer the same outcomes are one decision in other words. */
export function sameDecision(a: { options: RawAnswer[]; example: boolean }, b: { options: RawAnswer[]; example: boolean }): boolean {
    const all = [a, b].map(({ options, example }) => options.map(option => outcome(option, example)?.replace(/\([^()]*\)/g, "")).sort());
    return all.every(list => list.every(Boolean)) && all[0].join("|") === all[1].join("|") && all[0].some(text => text!.includes(" > "));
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
