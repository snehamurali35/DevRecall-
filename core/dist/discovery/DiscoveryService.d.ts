import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { AnalyzerOutput } from "../models/Analysis.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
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
export declare class DiscoveryService {
    private readonly provider;
    constructor(provider: AIProvider);
    generate(output: AnalyzerOutput, root: string, registeredChecks: SupportedCheck[], catalogQuestions: GeneratedQuestion[], limit: number): Promise<GeneratedQuestion[]>;
}
