import type { DependencyIndex } from "../dependencies/DependencyIndex.js";
import type { AnalysisData } from "./AnalysisSandbox.js";
import { type SemanticReviewJob } from "./SemanticEvidence.js";
/** Only analyzer facts from files verified against disk, nearest to the changed method first. */
export declare function analysisData(job: SemanticReviewJob, index: DependencyIndex | undefined, isCurrent: ((file: string) => Promise<boolean>) | undefined): Promise<AnalysisData>;
