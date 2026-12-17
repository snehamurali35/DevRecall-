import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { ConfirmedAnswer } from "../models/ConfirmedAnswer.js";
import type { Decision } from "../models/Decision.js";
export declare class DecisionBuilder {
    build(result: GeneratedQuestion, selected: ConfirmedAnswer, projectRoot: string): Decision;
}
