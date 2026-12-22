import type { MethodEntry } from "../dependencies/DependencyIndex.js";
import { type SemanticReviewJob } from "./SemanticEvidence.js";
/** What a changed value means for one guarded call in a method that reads it. */
export interface ReaderEffect {
    text: string;
    effect: "stops" | "starts" | "same";
}
/**
 * Applies the recorded and the current value to the conditions in methods that read the property.
 * Lexical like the other checks: it compares constants, it does not follow the object.
 */
export declare function readerEffects(job: SemanticReviewJob, readers: MethodEntry[]): ReaderEffect[];
