import { z } from "zod";

export const ProposedConditionSchema = z.object({

    check: z.string().min(1),

    operator: z.string().min(1),

    expected: z.union([z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.boolean()]),
    target: z.object({ annotation: z.string().min(1) }).strict().nullable().optional()

}).strict();

export const RawAnswerSchema = z.object({

    label: z.string().min(1),

    reason: z.string().min(1),

    consequence: z.string().min(1),

    currentCodeImpact: z.string().min(1),

    proposedCondition:
        ProposedConditionSchema.nullable()

}).strict();

export const RawQuestionSchema = z.object({

    category: z.string().min(1),

    considerationId: z.string().min(1),

    question: z.string().min(1),

    explanation: z.string().min(1),

    options: z.array(RawAnswerSchema).min(2).max(5)

}).strict();

export const RawResponseSchema = z.object({

    questions: z.array(RawQuestionSchema).max(3)

}).strict();

export type RawAnswer =
    z.infer<typeof RawAnswerSchema>;

export type RawQuestion =
    z.infer<typeof RawQuestionSchema>;

export type RawResponse =
    z.infer<typeof RawResponseSchema>;