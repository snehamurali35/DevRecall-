import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { DependencyIndex } from "../dependencies/DependencyIndex.js";
import type { AnalyzerOutput, SourceFacts } from "../models/Analysis.js";
import type { Decision } from "../models/Decision.js";
import type { SemanticReviewPlan } from "../semantic/SemanticEvidence.js";
import type { SemanticReviewResult } from "../semantic/SemanticReviewService.js";
import { type Project } from "./CodeChecks.js";
import type { ProbeOptions } from "./MethodProbe.js";
/** Lines that are new, or that stand under fewer conditions than before. */
export declare function changedLines(main: string, project: Project, before: string | undefined): string[];
export interface CheckedFindings {
    questions: GeneratedQuestion[];
    facts: Decision[];
}
/** Questions about what the code of a saved file leaves open, and the clear rules that are recorded without asking. */
export declare function checkedQuestions(provider: AIProvider, index: DependencyIndex, output: AnalyzerOutput, root: string, readme: string, { before, only, superseded, onStep }: ProbeOptions, limit?: number): Promise<CheckedFindings>;
export interface CheckOutcome {
    /** Broken for certain, read from the code. Shown without asking the model. */
    broken: Map<string, SemanticReviewResult>;
    /** Decisions whose check gave a clear answer. Warnings about them that are not in the plan are over. */
    settled: Set<string>;
    /** Notes about something nobody confirmed, or that the code alone does not show. */
    notes: string[];
    /** Applied to the saved decisions. Undefined when nothing changed. */
    update?: (decisions: Decision[]) => Decision[];
}
/**
 * Looks up every saved check the changed file has to do with. What holds is not reviewed by the model, what is broken is reported from the code,
 * and only what the code does not show stays in the plan. `previous`: the file as it was before this save, if known.
 */
export declare function reviewChecks(plan: SemanticReviewPlan, decisions: Decision[], index: DependencyIndex, root: string, file: string, provider: AIProvider | undefined, previous?: SourceFacts): Promise<CheckOutcome>;
