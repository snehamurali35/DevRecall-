import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { MethodCase } from "./MethodCases.js";
import type { ProbedMethod } from "./DiscoveryService.js";
/**
 * Questions about a method DevRecall has already run on example inputs. The answer is saved as a requirement
 * and later compared with changed code, so it has to say which method, which value and which outcome.
 */
/** A changed result, a limit or two conditions at once always hold a decision. For other methods "nothing to ask" is a fair answer. */
export declare const needsQuestion: (probed: ProbedMethod) => boolean;
export declare function specificSchema(anchor: string, factIds: string[], probed: ProbedMethod, withChecks: boolean, limit: number): Record<string, unknown>;
export declare function specificPrompt(input: object, probed: ProbedMethod, limit: number, corrections: string[]): string;
/** Why a question or an answer is too general to be checked against code later; undefined when it is precise. */
export declare function unspecific(question: string, options: RawAnswer[], facts: string[], cited: string[], method: MethodFacts): string | undefined;
/** Compares "returns 0" with what the method was seen to do. Anything else is left open. */
export declare function meetsExpectation(result: string, expected: string): boolean | undefined;
/**
 * The question DevRecall can write itself: the change gave another result for a known input, and only the
 * developer knows which one is the rule. Used when the model has no usable question about a changed method.
 */
export declare function changeQuestion(anchor: string, method: MethodFacts, change: NonNullable<ProbedMethod["change"]>, probed?: ProbedMethod): object;
/** Asked whenever historical verification saw a conflict: was that decision broken by mistake, or is there a new intent? */
export declare function earlierQuestion(anchor: string, method: MethodFacts, probed: ProbedMethod, index: number, related?: string[]): object;
/** What picking an answer means for the current code. Computed, not the model's opinion. */
export declare function caseImpact(example: MethodCase | undefined, expected: string | undefined): string;
