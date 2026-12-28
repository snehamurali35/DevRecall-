import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { ProbedMethod } from "./DiscoveryService.js";
import type { MethodCase } from "./MethodCases.js";
/** "a.getX() = 1, name = "x"" as names and values. */
export declare const inputValues: (inputs: string) => Map<string, string>;
/** Whether the change made a difference for these inputs; undefined when the earlier version was not run on them. */
export declare const affected: (item: MethodCase | undefined) => boolean | undefined;
/** Which version an answer keeps: what the model says, or what its expected outcome shows. */
export declare function versionOf(given: unknown, expected: string | undefined, example: MethodCase): "earlier" | "current" | undefined;
/**
 * After a change the two answers are known: the behavior before and the behavior now. An answer that is said to keep one of
 * them must describe it. "Approve before reimbursing" is no rule for a version that did not reimburse at all in that case.
 */
export declare function mismatched(options: RawAnswer[], example: MethodCase, changes: string[]): string | undefined;
/**
 * The developer picks an answer together with its reason, so a reason must not say the opposite of what that version does: "so that
 * orders of 50 or more are free if they weigh over 20", where it charges them. Such a reason is cut off; the rule stays.
 */
export declare function withoutFalseReason(option: RawAnswer, probed: ProbedMethod): RawAnswer;
/** What a sentence says about one version although the runs show otherwise. Questions, wishes and looks back claim nothing. */
export declare function falseClaim(text: string, version: "earlier" | "current", probed: ProbedMethod): string | undefined;
/** Why a label would tell the developer something else than what the answer saves. */
export declare function misleadingLabel(label: string, version: "earlier" | "current", probed: ProbedMethod): string | undefined;
/** Two questions that offer the same outcomes are one decision in other words. */
export declare function sameDecision(a: {
    options: RawAnswer[];
    example: boolean;
}, b: {
    options: RawAnswer[];
    example: boolean;
}): boolean;
/** "Immediately after" would forbid a harmless line in between. What counts is the order. */
export declare const orderOnly: (text: string) => string;
/** The accepted decision that already says this. Only close wording counts: "refund only if" is not "refund if", and 24 is not 48. */
export declare function decidedAlready(rule: string, decided: string[]): string | undefined;
/** Whether the rules speak of this code already: of every constant in it, or of its condition. */
export declare function answers(detail: string, rules: string[]): boolean;
/** Two answers that ask the code for the same, perhaps for another reason. Another limit, operator or name makes it another behavior. */
export declare function sameBehavior(a: string, b: string): boolean;
/** "Only if time > lastScan" for code that returns when "time < lastScan": at the same time both differ. The code has the last word on what it does. */
export declare function otherLimit(rule: string, code: string): string | undefined;
/** The earlier rule with "for every appointment" behind it is still the earlier rule. Where it loses a condition or applies regardless of one, it is a new one. */
export declare function restates(rule: string, earlier: string): boolean;
/** The other decision about the call this rule demands, when the earlier one does not speak of that call. */
export declare function belongsTo(rule: string, earlier: string, decided: string[]): string | undefined;
/** The question asks why a comes before b, the answer speaks of another order. */
export declare function otherOrder(question: string, rule: string): boolean;
/** Why the question or one of its rules contradicts what the method was seen to do; undefined when nothing does. */
export declare function untrue(question: string, options: RawAnswer[], example: MethodCase | undefined, earlier: boolean, probed: ProbedMethod, method: MethodFacts, anchor: string): string | undefined;
/** "build the award ID using the user ID" when the code builds awardId from other values. Undefined when that cannot be read from the code. */
export declare function madeFromOther(rule: string, code: string): string | undefined;
