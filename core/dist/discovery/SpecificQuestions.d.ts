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
export declare const VAGUE: RegExp;
/** Why a question or an answer is too general to be checked against code later; undefined when it is precise. */
export declare function unspecific(question: string, options: RawAnswer[], facts: string[], cited: string[], method: MethodFacts): string | undefined;
/** Compares "returns 0" with what the method was seen to do. Anything else is left open. */
export declare function meetsExpectation(result: string, expected: string): boolean | undefined;
/** The same detail for a review: "no longer calls appointment.setCancelled(true)". */
export declare const changeHeadline: (changes: string[]) => string | undefined;
/** A question DevRecall wrote itself, with what the model needs to know to word it better. */
export interface Draft {
    questions: {
        question: string;
        explanation: string;
        options: RawAnswer[];
        [field: string]: unknown;
    }[];
    changed: string;
    decision?: string;
}
type Change = NonNullable<ProbedMethod["change"]>;
/** The change gave another result for a known input, and only the developer knows which one is meant. */
export declare function changeQuestion(anchor: string, method: MethodFacts, change: Change, probed: ProbedMethod): Draft;
/** The changed case the decision speaks about: for "orders of 50 or more" not one with a total of 12. */
export declare function fittingCase(probed: ProbedMethod, decision: string): number | undefined;
/** Asked whenever historical verification saw a conflict: was that decision broken by mistake, or is there a new intent? */
export declare function earlierQuestion(anchor: string, method: MethodFacts, probed: ProbedMethod, index: number, related?: string[]): Draft;
/** What picking an answer means for the current code. Computed, not the model's opinion. */
export declare function caseImpact(example: MethodCase | undefined, expected: string | undefined, earlier?: boolean): string;
/** A choice the logic of a file rests on: why something is done, or why in this way. Found by reading the file, not by comparing versions. */
export interface LogicDecision {
    method: string;
    decision: string;
    detail: string;
    unclear: string;
    reasons: string[];
    look: string; /** Code of other methods that belong to it. */
    around?: string[];
}
/** The parts of a file that matter: its head and the methods named. A small model cannot read a very long file at once. */
export declare function excerpt(code: string, names: string[], max: number): string;
export declare const logicSchema: (methods: string[], max: number) => {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        decisions: {
            type: string;
            minItems: number;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: {
                    decision: {
                        type: string;
                    };
                    method: {
                        enum: string[];
                    };
                    reasons: {
                        type: string;
                        minItems: number;
                        maxItems: number;
                        items: {
                            type: string;
                        };
                    };
                };
            };
        };
    };
};
export declare const logicPrompt: (code: string, input: object, max: number) => string;
export declare const intentSchema: (ids: string[]) => {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        evidenceIds: {
            type: string;
            minItems: number;
            maxItems: number;
            items: {
                enum: string[];
            };
        };
        answers: {
            type: string;
            minItems: number;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: {
                    fits: {
                        type: string;
                    };
                };
            };
        };
    };
};
export declare const intentPrompt: (item: LogicDecision, code: string, facts: {
    id: string;
    text: string;
}[], problem: string | undefined, decided?: string[]) => string;
export {};
