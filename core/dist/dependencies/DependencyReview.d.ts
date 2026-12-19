import type { AnalyzerOutput } from "../models/Analysis.js";
import { type SemanticReviewPlan } from "../semantic/SemanticEvidence.js";
import { DependencyIndex } from "./DependencyIndex.js";
/** Only compare methods in the changed file that the candidate graph links to a decision. */
export declare function planDependencyReviews(output: AnalyzerOutput, index: DependencyIndex, file: string): SemanticReviewPlan;
