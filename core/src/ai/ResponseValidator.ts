import { RawResponseSchema } from "./RawResponseSchema.js";
import type { RawQuestion } from "./RawResponseSchema.js";

import { conditionProblem } from "../memory/MonitoringCondition.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
export type { SupportedCheck } from "../memory/MonitoringCondition.js";
export type Question = RawQuestion;

export class ResponseValidator {
    validate(response: unknown, supportedChecks: SupportedCheck[]): Question[] {
        const parsed = RawResponseSchema.parse(response);
        return parsed.questions.map(question => ({
            ...question,
            options: question.options.map(option => {
                if (option.proposedCondition) {
                    const problem = conditionProblem(option.proposedCondition, supportedChecks);
                    if (problem) {
                        // An unsupported suggestion must never become a saved condition.
                        // Preserve the useful question rather than failing the entire review.
                        console.warn(`DevRecall omitted an invalid proposed condition: ${problem}`);
                        return { ...option, proposedCondition: null };
                    }
                }
                return option;
            })
        }));
    }
}
