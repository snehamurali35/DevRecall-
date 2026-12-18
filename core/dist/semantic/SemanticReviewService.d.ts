import type { AIProvider } from "../ai/AIProvider.js";
import type { SemanticEvidence, SemanticReviewJob } from "./SemanticEvidence.js";
export type SemanticReviewStatus = "POTENTIAL_CONFLICT" | "NO_CONFLICT_OBSERVED" | "UNKNOWN";
export interface SemanticReviewResult {
    decisionId: string;
    status: SemanticReviewStatus;
    explanation: string;
    consequence?: string;
    evidence: SemanticEvidence[];
    baselineKind: SemanticReviewJob["baselineKind"];
}
/** AI review is advisory only. It cannot change memory, execute checks, or claim VIOLATED. */
export declare class SemanticReviewService {
    private readonly provider;
    constructor(provider: AIProvider);
    review(job: SemanticReviewJob): Promise<SemanticReviewResult>;
}
