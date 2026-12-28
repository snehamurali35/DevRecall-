import type { AIProvider } from "../ai/AIProvider.js";
import type { AnalysisResult } from "../models/Analysis.js";
import type { Decision } from "../models/Decision.js";
import { type SemanticReviewJob } from "../semantic/SemanticEvidence.js";
import type { SemanticReviewResult } from "../semantic/SemanticReviewService.js";
/** A change goes against a saved decision and the developer wants to change the decision, not the code. The model proposes what may apply from now on; the developer selects. */
export interface NewIntent {
    label: string;
    rule: string;
    reason: string;
    ifBroken: string;
}
/** Up to three intents that fit the changed code; none when the model has nothing usable. `code` holds the saved files involved. */
export declare function proposeIntents(provider: AIProvider, job: SemanticReviewJob, result: SemanticReviewResult, code: string[], decided: string[]): Promise<NewIntent[]>;
/** The selected intent as a decision of its own, recorded with the code as it is now. The store keeps the replaced one as history. */
export declare function changedDecision(job: SemanticReviewJob, result: SemanticReviewResult, intent: NewIntent, analysis: AnalysisResult, root: string, offered?: NewIntent[]): Decision;
