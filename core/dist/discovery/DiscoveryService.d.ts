import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
import type { InvestigatedSource } from "./Provenance.js";
type Fact = {
    id: string;
    text: string;
    origin?: {
        file: string;
        symbol: string;
        relationship: string;
        via?: {
            file: string;
            symbol: string;
        };
        referenceName?: string;
        referenceMatch?: string;
        dataKey?: string;
    };
};
export type Anchor = {
    id: string;
    method: MethodFacts;
    facts: Fact[];
};
export declare const DISCOVERY_BATCH_SIZE = 3;
export declare const MAX_BATCH_QUESTIONS = 5;
export declare const DISCOVERY_SCHEMA: {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        questions: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: {
                    anchor: {
                        type: string;
                    };
                    evidenceIds: {
                        type: string;
                        minItems: number;
                        maxItems: number;
                        items: {
                            type: string;
                        };
                    };
                    category: {
                        type: string;
                    };
                    concernKey: {
                        type: string;
                    };
                    impact: {
                        enum: string[];
                    };
                    confidence: {
                        enum: string[];
                    };
                    question: {
                        type: string;
                    };
                    explanation: {
                        type: string;
                    };
                    options: {
                        type: string;
                        minItems: number;
                        maxItems: number;
                        items: {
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
                                currentCodeImpact: {
                                    type: string;
                                };
                                proposedCondition: {
                                    anyOf: ({
                                        type: string;
                                        additionalProperties?: undefined;
                                        required?: undefined;
                                        properties?: undefined;
                                    } | {
                                        type: string;
                                        additionalProperties: boolean;
                                        required: string[];
                                        properties: {
                                            check: {
                                                type: string;
                                            };
                                            operator: {
                                                type: string;
                                            };
                                            expected: {
                                                anyOf: {
                                                    type: string;
                                                }[];
                                            };
                                            target: {
                                                anyOf: ({
                                                    additionalProperties?: undefined;
                                                    required?: undefined;
                                                    properties?: undefined;
                                                    type: string;
                                                } | {
                                                    type: string;
                                                    additionalProperties: boolean;
                                                    required: string[];
                                                    properties: {
                                                        annotation: {
                                                            type: string;
                                                        };
                                                    };
                                                })[];
                                            };
                                        };
                                    })[];
                                };
                            };
                        };
                    };
                };
            };
        };
    };
};
export declare function buildAnchors(methods: MethodFacts[]): Anchor[];
/** Method anchors that have no accepted, dismissed or unresolved decision for their current snapshot. */
export declare function undecidedAnchors(output: AnalyzerOutput, _root: string): Anchor[];
export interface DiscoveryAugment {
    facts?: Record<string, string[]>;
    /** Provenance aligned index-for-index with `facts`. */
    sources?: Record<string, InvestigatedSource[]>;
}
export declare class DiscoveryService {
    private readonly provider;
    constructor(provider: AIProvider);
    generate(output: AnalyzerOutput, root: string, registeredChecks: SupportedCheck[], catalogQuestions: GeneratedQuestion[], limit: number, augment?: DiscoveryAugment, anchorIds?: string[]): Promise<GeneratedQuestion[]>;
    private generateBatch;
}
export {};
