import type { AnalyzerOutput, MethodFacts, AnalysisResult } from "../models/Analysis.js";
import type { Decision, SemanticBaseline } from "../models/Decision.js";
import { type ClaimCheck } from "./DeltaFacts.js";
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
    /** Key of a constant in another file whose value changed. The reviewed method is then the decision's own. */
    constant?: string;
    /** Why this linked change cannot affect a requirement that is only about another method. */
    outsideScope?: string;
    /** Other methods that use the changed property, whose own decisions say nothing about it. */
    alsoAffects?: string[];
}
/** The method under review: the changed one, or the one that uses a changed constant. */
export declare const reviewedMethod: (job: SemanticReviewJob) => {
    file: string;
    symbol: string;
};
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
/** Bounded lexical facts, with values when the analyzer supplied them. Order is syntactic, not a runtime trace. */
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
/**
 * The property that links the changed method to a decision about another method, when that decision says nothing about it. The other method
 * may behave differently now, but "send reminders only for tomorrow's list" is not broken because appointments are no longer marked as cancelled.
 */
export declare function linkedOnly(job: SemanticReviewJob): string | undefined;
/** The changed method reads or writes the property differently now. */
export declare const accessChanged: (job: SemanticReviewJob, key: string) => boolean;
/** Whether the change can concern the decision at all, read from the code and not from what a model says. */
export declare function checkClaim(job: SemanticReviewJob, picked?: readonly string[]): ClaimCheck;
/**
 * Decisions the change does not concern, with the one it does concern. Only when that one is reviewed as well: a change is never passed over.
 * A decision whose own statement is as before stands with itself: there is nothing to review.
 * Reviewing the others costs minutes each, and a small model tends to blame them for a change that is about something else.
 */
export declare function outsideTheChange(jobs: SemanticReviewJob[]): Map<SemanticReviewJob, SemanticReviewJob>;
