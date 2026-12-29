import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
export declare const DISCOVERY_PATTERN = "AI_DISCOVERED_CONCERN";
export declare function methodFingerprint(method: MethodFacts): string;
/** Like methodFingerprint, but a new value of a constant, a field or an annotation is a change worth asking about too. */
export declare const discoveryFingerprint: (method: MethodFacts) => string;
/** Resolves a linked method as it exists in a fresh project snapshot. */
export interface InvestigationContext {
    method(file: string, symbol: string): MethodFacts | undefined;
}
/**
 * Without `context` only the anchor method is compared (legacy behavior, fine for display).
 * With `context`, every investigated method and remembered decision that supplied evidence
 * must still match what the question was generated from; use it before confirming.
 */
export declare function isQuestionCurrent(question: GeneratedQuestion, output: AnalyzerOutput, context?: InvestigationContext): boolean;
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
