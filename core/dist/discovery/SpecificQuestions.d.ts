import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { MethodCase } from "./MethodCases.js";
import type { ProbedMethod } from "./DiscoveryService.js";
/**
 * Questions about a method DevRecall has already run on example inputs. The answer is saved as a requirement
 * and later compared with changed code, so it has to say which method, which value and which outcome.
 */
export declare function specificSchema(anchor: string, probed: ProbedMethod, withChecks: boolean, limit: number): Record<string, unknown>;
export declare function specificPrompt(input: object, probed: ProbedMethod, limit: number, corrections: string[]): string;
/** Why a question or an answer is too general to be checked against code later; undefined when it is precise. */
export declare function unspecific(question: string, options: RawAnswer[], facts: string[], cited: string[], method: MethodFacts): string | undefined;
/** Compares "returns 0" with what the method was seen to do. Anything else is left open. */
export declare function meetsExpectation(result: string, expected: string): boolean | undefined;
/** What picking an answer means for the current code. Computed, not the model's opinion. */
export declare function caseImpact(example: MethodCase | undefined, expected: string | undefined): string;
