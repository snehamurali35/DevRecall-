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
/** The question the model wrote about a decision behind the logic, as discovery accepts it, or what is wrong with it. */
export declare function logicQuestion(item: LogicDecision, anchor: string, row: Row | undefined, method: MethodFacts, facts: string[]): Row | string;
/** What makes a question about the logic weaker without making it wrong. The model gets one chance to improve it; after that the question is used as it is. */
export declare function incomplete(item: LogicDecision, row: Row, code: string, decided?: string[]): string | undefined;
/** The draft in the words of the model, or why those words cannot be used. */
export declare function worded(draft: Draft, id: string, row: Row | undefined, probed: ProbedMethod, method: MethodFacts, facts: string[], decided?: string[]): {
    draft: Draft;
} | {
    problem: string;
};
export {};
