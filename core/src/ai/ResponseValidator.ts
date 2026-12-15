import { z } from "zod";

const ConditionSchema = z.object({
    check: z.string(),
    operator: z.string(),
    expected: z.number().int()
});

const OptionSchema = z.object({
    label: z.string().min(1),
    reason: z.string().min(1),
    consequence: z.string().min(1),

    disposition: z.enum([
        "accepted",
        "requires-change",
        "unresolved"
    ]),

    condition: ConditionSchema.nullable()
});

const QuestionSchema = z.object({
    category: z.string(),
    considerationId: z.string(),
    question: z.string().min(1),
    explanation: z.string().min(1),
    options: z.array(OptionSchema).min(2)
});

export const ResponseSchema = z.object({
    questions: z.array(QuestionSchema).max(3)
});

export type Question = z.infer<typeof QuestionSchema>;

export interface SupportedCheck {
    checkId: string;
    description: string;
    valueType: string;
    operators: string[];
    requiredContext: string[];
}

export class ResponseValidator {

    validate(
        response: unknown,
        supportedChecks: SupportedCheck[]
    ): Question[] {

        const parsed = ResponseSchema.parse(response);

        for (const question of parsed.questions) {

            for (const option of question.options) {

                const condition = option.condition;
                if (
                    option.disposition !== "accepted" &&
                    option.condition !== null
                ) {
                    throw new Error(
                        `Option "${option.label}" cannot have a monitoring ` +
                        `condition with disposition "${option.disposition}"`
                    );
                }
                if (!condition) {
                    continue;
                }
                
                const supportedCheck =
                    supportedChecks.find(
                        check => check.checkId === condition.check
                    );

                if (!supportedCheck) {
                    throw new Error(
                        `Unsupported check: ${condition.check}`
                    );
                }

                if (!supportedCheck.operators.includes(
                    condition.operator
                )) {
                    throw new Error(
                        `Unsupported operator: ${condition.operator}`
                    );
                }

                if (supportedCheck.valueType !== "integer") {
                    throw new Error("Unsupported condition value type");
                }

                if (
                    condition.check === "deployment-replicas" &&
                    condition.expected < 0
                ) {
                    throw new Error("Replica count cannot be negative");
                }
            }
        }

        return parsed.questions;
    }
}