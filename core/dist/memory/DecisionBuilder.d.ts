import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { ConfirmedAnswer } from "../models/ConfirmedAnswer.js";
import type { Decision } from "../models/Decision.js";
import type { AnalysisResult } from "../models/Analysis.js";
/** The chosen answer describes something the current code does not do. */
export declare const notInCodeYet: (impact?: string) => boolean;
export declare class DecisionBuilder {
    build(result: GeneratedQuestion, selected: ConfirmedAnswer, projectRoot: string, analysis?: AnalysisResult): Decision;
}
