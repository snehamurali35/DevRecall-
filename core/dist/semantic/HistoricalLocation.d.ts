import type { SourceFacts } from "../models/Analysis.js";
import type { SemanticReviewJob } from "./SemanticEvidence.js";
/** Resolve a method location from the current analyzed file, never from model text. */
export interface HistoricalLocation {
    file: string;
    symbol: string;
    lineNumber: number;
}
export declare function locateHistoricalMethod(facts: SourceFacts | null | undefined, root: string, file: string, job: SemanticReviewJob): HistoricalLocation | undefined;
