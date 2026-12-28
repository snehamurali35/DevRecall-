import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { ConfirmedAnswer } from "../models/ConfirmedAnswer.js";
import type { Decision } from "../models/Decision.js";
import type { AnalysisResult } from "../models/Analysis.js";
/** The chosen answer describes something the current code does not do: a run showed it, or the model read it that way. */
export declare const notInCodeYet: ({ contract }: Pick<Decision, "contract">) => boolean;
export declare class DecisionBuilder {
    build(result: GeneratedQuestion, selected: ConfirmedAnswer, projectRoot: string, analysis?: AnalysisResult): Decision;
}
