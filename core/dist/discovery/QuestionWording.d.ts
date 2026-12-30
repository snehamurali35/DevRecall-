import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { ProbedMethod } from "./DiscoveryService.js";
import { type Draft, type LogicDecision } from "./SpecificQuestions.js";
export declare const wordingSchema: (drafts: Draft[]) => {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        questions: {
            type: string;
            minItems: number;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: {
                    id: {
                        enum: string[];
                    };
                    purpose: {
                        type: string;
                    };
                    question: {
                        type: string;
                    };
                    explanation: {
                        type: string;
                    };
                    earlier: {
                        type: string;
                        additionalProperties: boolean;
                        required: string[];
                        properties: {
                            label: {
                                type: string;
                            };
                            reason: {
                                type: string;
                            };
                            consequence: {
                                type: string;
                            };
                        };
                    };
                    current: {
                        type: string;
                        additionalProperties: boolean;
                        required: string[];
                        properties: {
                            label: {
                                type: string;
                            };
                            reason: {
                                type: string;
                            };
                            consequence: {
                                type: string;
                            };
                        };
                    };
                };
            };
        };
    };
};
export declare function wordingPrompt(drafts: Draft[], method: MethodFacts, probed: ProbedMethod, findings: string[], corrections: string[]): string;
type Row = Record<string, unknown>;
/** What the code does today at the place a topic is about, as a rule. Read from the statements and what they depend on, not from what the model says. */
export declare function todayRule(name: string, detail: string, method: MethodFacts): string | undefined;
/**
 * The answers as they can be offered. What the code does today comes from DevRecall (`item.today`); the model may word it, but not turn it into something else.
 * An alternative that needs a person, system or method the project does not have is left out: nobody can choose it.
 */
export declare function groundedAnswers(item: LogicDecision, row: Row | undefined, known: string): Row | undefined;
/** What a second try could do better about a question that can be used as it is: words from the code, or a question to which today's behavior is no answer. */
export declare function improvable(question: Row, row: Row): string | undefined;
/** Where a decision shows, for somebody who reads the question and not the code. */
export declare const placeOf: (method: string) => string;
/** The question the model wrote about a decision behind the logic, as discovery accepts it, or what is wrong with it. */
export declare function logicQuestion(item: LogicDecision, anchor: string, row: Row | undefined, method: MethodFacts, facts: string[], decided?: string[]): Row | string;
/**
 * The answers that ask for different behaviors: one that the code follows, and those that would need other code. When the model has only one behavior
 * for its reasons, the opposite is added, so that there is something to decide. Nothing when that cannot be said either.
 */
export declare function distinct(options: RawAnswer[], fits: unknown[], item: LogicDecision, method: MethodFacts): RawAnswer[];
/** What makes a question about the logic weaker without making it wrong. The model gets one chance to improve it; after that the answers concerned are left out. */
export declare function incomplete(item: LogicDecision, row: Row, code: string, decided?: string[], sorted?: boolean): string | undefined;
/** The draft in the words of the model, or why those words cannot be used. */
/** The reasons the model gave, for answers whose question or label was refused. */
export declare function withReasons(draft: Draft, row: Row | undefined, probed: ProbedMethod): Draft;
export declare function worded(draft: Draft, id: string, row: Row | undefined, probed: ProbedMethod, method: MethodFacts, facts: string[], decided?: string[]): {
    draft: Draft;
} | {
    problem: string;
};
export {};
