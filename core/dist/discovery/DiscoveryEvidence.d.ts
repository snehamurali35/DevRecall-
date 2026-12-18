import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
export declare const DISCOVERY_PATTERN = "AI_DISCOVERED_CONCERN";
export declare function methodFingerprint(method: MethodFacts): string;
export declare function isQuestionCurrent(question: GeneratedQuestion, output: AnalyzerOutput): boolean;
export declare function isQuestionReviewed(question: GeneratedQuestion, output: AnalyzerOutput, root: string): boolean;
export declare function discoveryEligible(output: AnalyzerOutput): boolean;
export declare function reviewSignature(output: AnalyzerOutput, enabled: boolean, root: string, file: string): string;
/** Project-local feedback statistics, not a global learned rule or cross-project data. */
export declare function summarizeDiscoveryFeedback(output: AnalyzerOutput): {
    concernKey: string;
    confirmed: number;
    dismissed: number;
    unresolved: number;
}[];
