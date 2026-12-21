import type { AnalyzerOutput, MethodFacts, AnalysisResult } from "../models/Analysis.js";
import type { Decision, SemanticBaseline } from "../models/Decision.js";
export type SemanticEvidence = {
    id: string;
    kind: "current" | "added" | "removed" | "original-citation" | "context" | "delta";
    text: string;
};
export interface SemanticReviewJob {
    decision: Decision;
    key: string;
    snapshotKey: string;
    baselineKind: "recorded-method-facts" | "legacy-citations-only";
    evidence: SemanticEvidence[];
    hasVisibleChange: boolean;
    relatedContext?: {
        changedFile: string;
        changedSymbol: string;
        anchorFile: string;
        relationship: string;
    };
    contextFiles?: string[];
}
export interface SemanticReviewPlan {
    jobs: SemanticReviewJob[];
    unchanged: {
        key: string;
        snapshotKey: string;
    }[];
    unavailable: {
        decision: Decision;
        key: string;
        snapshotKey: string;
        reason: string;
    }[];
}
/** Bounded, literal-free lexical facts. Order is syntactic, not a runtime trace. */
export declare function semanticFacts(method: MethodFacts): string[];
/**
 * The analyzer's calls list is not subject to the bounded syntax tree limit.
 * Retain an exact-name count even when that occurrence was beyond the general
 * semanticFacts() call budget. This is lexical cardinality, not execution.
 */
export declare function referenceSemanticFacts(method: MethodFacts, name: string): string[];
export declare function dataSemanticFacts(method: MethodFacts, key: string): string[];
export declare function captureSemanticBaseline(analysis: AnalysisResult, file: string, symbol: string): SemanticBaseline | undefined;
export declare function semanticDecisionKey(decision: Decision): string;
export declare function planSemanticReviews(output: AnalyzerOutput, root: string, sourceFile: string): SemanticReviewPlan;
