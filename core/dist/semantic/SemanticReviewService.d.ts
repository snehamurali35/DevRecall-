import type { AIProvider } from "../ai/AIProvider.js";
import type { SemanticEvidence, SemanticReviewJob } from "./SemanticEvidence.js";
export type SemanticReviewStatus = "POTENTIAL_CONFLICT" | "NO_CONFLICT_OBSERVED" | "UNKNOWN";
export interface SemanticReviewResult {
    decisionId: string;
    category: string;
    status: SemanticReviewStatus;
    explanation: string;
    consequence?: string;
    evidence: SemanticEvidence[];
    baselineKind: SemanticReviewJob["baselineKind"];
}
/** Invalid/missing model rows are retryable failures, not completed UNKNOWN reviews. */
export interface SemanticBatchOutcome {
    job: SemanticReviewJob;
    result?: SemanticReviewResult;
    failure?: string;
}
/** No count cap per save: process every job in small request-sized batches.
 * A large individual review is sent alone, retaining its existing bounded evidence. */
export declare function partitionSemanticReviews(jobs: SemanticReviewJob[]): SemanticReviewJob[][];
/** Advisory review only. This service cannot execute checks or change memory. */
export declare class SemanticReviewService {
    private readonly provider;
    constructor(provider: AIProvider);
    review(job: SemanticReviewJob): Promise<SemanticReviewResult>;
    reviewBatch(jobs: SemanticReviewJob[]): Promise<SemanticBatchOutcome[]>;
    /** Yield valid batch results immediately, then retry invalid rows individually once.
     * Never reinterpret cross-review citation IDs or retry valid insufficient-evidence results. */
    reviewWithRecovery(jobs: SemanticReviewJob[], canReview?: (job: SemanticReviewJob) => Promise<boolean>, onRetry?: (job: SemanticReviewJob, reason: string) => void): AsyncGenerator<SemanticBatchOutcome>;
    private runReviews;
}
