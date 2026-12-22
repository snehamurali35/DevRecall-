import type { AnalyzerOutput, MethodFacts, AnalysisResult } from "../models/Analysis.js";
import type { Decision, SemanticBaseline } from "../models/Decision.js";
import { type LogicDelta } from "./LogicModel.js";
export type SemanticEvidence = {
    id: string;
    kind: "current" | "added" | "removed" | "original-citation" | "context" | "delta" | "probe" | "analysis";
    text: string;
};
export interface MethodVersion {
    facts: string[];
    calls?: string[];
    shape?: string[] | null;
}
export interface SemanticReviewJob {
    decision: Decision;
    key: string;
    snapshotKey: string;
    baselineKind: "recorded-method-facts" | "legacy-citations-only";
    evidence: SemanticEvidence[];
    hasVisibleChange: boolean;
    /** Before/after conditions, when both versions were completely modelled. */
    logic?: LogicDelta;
    /** Both versions as the analyzer described them, for follow-up analyses. */
    versions?: {
        before?: MethodVersion;
        after: MethodVersion;
    };
    relatedContext?: {
        changedFile: string;
        changedSymbol: string;
        anchorFile: string;
        relationship: string;
    };
    contextFiles?: string[];
    /** Why this linked change cannot affect a requirement that is only about another method. */
    outsideScope?: string;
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
export declare const wholeShape: (method: MethodFacts) => {
    semanticShape: string[];
} | {
    semanticShape?: undefined;
};
export declare function methodVersions(baseline: SemanticBaseline | null | undefined, method: MethodFacts, current: string[]): {
    before?: {
        facts: string[];
        shape: string[] | undefined;
    } | undefined;
    after: {
        facts: string[];
        calls: string[];
        shape: string[] | undefined;
    };
};
export declare function semanticDecisionKey(decision: Decision): string;
export declare function planSemanticReviews(output: AnalyzerOutput, root: string, sourceFile: string): SemanticReviewPlan;
