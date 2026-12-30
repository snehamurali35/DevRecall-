import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { InvestigationStep } from "../models/Decision.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
import type { AddedCode } from "../semantic/DeltaFacts.js";
import type { InvestigatedSource } from "./Provenance.js";
import type { MethodCase } from "./MethodCases.js";
import { type LogicDecision } from "./SpecificQuestions.js";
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
export interface ProbedMethod {
    /** Computed behavior on concrete inputs, citable as M1.C1, M1.C2, ... */
    cases: MethodCase[];
    /** Constants the method uses, with their values, citable as M1.K1, ... */
    constants: string[];
    /** What changed since the method was last asked about, citable as M1.D1, ... */
    changes: string[];
    /** What the developer decided about this method before, citable as M1.E1, ... `conflict` for the one the change is about: it is asked whether it still holds. */
    earlier: {
        id: string;
        text: string;
        conflict: boolean;
    }[];
    /** Verification saw the change break a decision, whether or not it is clear which one it is about. */
    reported?: boolean;
    /** A change was taken back: the method does again what it did when a decision was made. */
    restored?: boolean;
    /** Names of what changed and no decision speaks of, when something changed that is decided as well or nothing is decided. */
    fresh?: string[];
    /** The first new step no decision speaks of. `mixed`: the rest of the change is decided. */
    added?: AddedCode;
    additions?: AddedCode[];
    mixed?: boolean;
    /** Steps that are gone, and no decision speaks of them. */
    removed?: AddedCode[];
    /** The change waited for a choice about a warning. What the warning was not about has not been asked yet. */
    waited?: boolean;
    /** More runs, to test the rules of the answers on. */
    trials?: MethodCase[];
    /** The functions written to look into it, and what came out. */
    looked?: InvestigationStep[];
    /** The method before the change. */
    earlierCode?: string;
    /** Something this and another method did together before the change and no longer do. */
    broken?: {
        then: string;
        says: string;
        inputs: string;
        before: string;
        after: string;
    }[];
    /** An input for which the change gave another result. It is also the first case. */
    change?: {
        inputs: string;
        before: string;
        after: string;
    };
}
export interface DiscoveryAugment {
    /** What to ask about the logic of the method, with the code to read. The change itself is then asked about only when it broke a decision. */
    logic?: {
        code: string;
        decisions: LogicDecision[]; /** How many of them are asked about now. The others are returned in `left`. */
        room?: number;
        left?: LogicDecision[]; /** All decisions found in this change. */
        change?: {
            id: string;
            topics: string[];
        };
    };
    facts?: Record<string, string[]>;
    /** Provenance aligned index-for-index with `facts`; undefined for a finding about no other method. */
    sources?: Record<string, (InvestigatedSource | undefined)[]>;
    /** Set when the method was probed: questions must then be about concrete cases, values and names. */
    probed?: Record<string, ProbedMethod>;
}
export declare class DiscoveryService {
    private readonly provider;
    constructor(provider: AIProvider);
    generate(output: AnalyzerOutput, root: string, registeredChecks: SupportedCheck[], catalogQuestions: GeneratedQuestion[], limit: number, augment?: DiscoveryAugment, anchorIds?: string[]): Promise<GeneratedQuestion[]>;
    private generateBatch;
    /** Why the method works the way it does. The answers are different intents, whether or not anything changed. */
    private askAboutLogic;
    /**
     * What the change did is computed, so DevRecall decides what is asked and which rule each answer saves. The model words it.
     * Where generated code found another method that matters, the model may add a question of its own about that.
     */
    private askAboutChange;
    private accept;
}
export {};
