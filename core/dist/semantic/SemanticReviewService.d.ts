import type { AIProvider } from "../ai/AIProvider.js";
import { type SemanticEvidence, type SemanticReviewJob } from "./SemanticEvidence.js";
import { type FollowUpOptions, type FollowUpStep } from "./FollowUpInvestigation.js";
export type SemanticReviewStatus = "POTENTIAL_CONFLICT" | "NO_CONFLICT_OBSERVED" | "UNKNOWN";
export interface SemanticReviewResult {
    decisionId: string;
    category: string;
    status: SemanticReviewStatus;
    explanation: string;
    consequence?: string;
    evidence: SemanticEvidence[];
    baselineKind: SemanticReviewJob["baselineKind"];
    /** The change as DevRecall computed it. The explanation is the model's own wording and may describe it wrongly. */
    change?: string;
    /** What the changed method does differently, computed: "no longer calls appointment.setCancelled(true)". */
    headline?: string;
    /** Questions asked, and checks run, before this result was accepted. */
    followUp?: FollowUpStep[];
    /** UNKNOWN only: a condition tied to the requirement changed and no conflict could not be ruled out. */
    needsReview?: boolean;
    /** A saved check found this in the code. The model was not asked. */
    readFromCode?: boolean;
}
/** Invalid/missing model rows are retryable failures, not completed UNKNOWN reviews. */
export interface SemanticBatchOutcome {
    job: SemanticReviewJob;
    result?: SemanticReviewResult;
    failure?: string;
    /** Second look: the model itself said the other code agrees with what is written now. */
    dependentCodeFits?: boolean;
    /** Second look: no conflict, because the change does not concern the decision at all. */
    offTopic?: boolean;
    /** The model said its conflict depends on code it was not shown. */
    needsOtherCode?: boolean;
}
/** Text that hit the length limit stops anywhere, sometimes in a stray character of another script. */
export declare function finishSentence(text: string): string;
/** "issued even if hours < 24" lacks its subject; what the developer saved with the decision says it whole. */
export declare function wholeSentence(text: string, saved: string | undefined): string;
/** No count cap per save: process every job in small request-sized batches.
 * A large individual review is sent alone, retaining its existing bounded evidence. */
export declare function partitionSemanticReviews(jobs: SemanticReviewJob[]): SemanticReviewJob[][];
/** Advisory review only. This service cannot execute checks or change memory. */
export declare class SemanticReviewService {
    private readonly provider;
    private readonly followUp;
    constructor(provider: AIProvider, followUp?: FollowUpOptions);
    review(job: SemanticReviewJob): Promise<SemanticReviewResult>;
    reviewBatch(jobs: SemanticReviewJob[]): Promise<SemanticBatchOutcome[]>;
    /** Yield valid batch results immediately, then retry invalid rows individually once.
     * Never reinterpret cross-review citation IDs or retry valid insufficient-evidence results. */
    reviewWithRecovery(jobs: SemanticReviewJob[], canReview?: (job: SemanticReviewJob) => Promise<boolean>, onRetry?: (job: SemanticReviewJob, reason: string) => void): AsyncGenerator<SemanticBatchOutcome>;
    /**
     * A claim is only shown when the code bears it out. The statements the rule is about are compared, with their conditions and
     * values: as before, there is nothing to warn about; different, the claim stands; not to be found, it is shown as open.
     */
    private checked;
    /** When the statement of the rule changed and a run shows that what it asks for no longer happens, no doubt of the model is left to weigh. */
    private proof;
    /** A rule in business words names no code. The model says which statements it means, and is not told what changed. */
    private linesOfRule;
    /**
     * Anything short of a reported conflict is provisional. The model says whether the facts and
     * delta were enough; if not, its questions are answered and the review runs once more. "No
     * conflict" survives only if no changed condition tied to the requirement is left unexplained
     * and no information the model asked for is still missing.
     */
    private settle;
    /** A concrete case makes a reported conflict checkable, and costs no model call. */
    private withExample;
    private trace;
    private missingInformation;
    private runReviews;
}
