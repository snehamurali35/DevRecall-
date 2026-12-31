import { z } from "zod";
import type { SavedCheck } from "../discovery/CodeChecks.js";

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

    questions: z.array(RawQuestionSchema).max(5)

}).strict();

export type RawAnswer =
    z.infer<typeof RawAnswerSchema> & {
        /** The whole rule in one sentence, saved as the decision. Only questions about a probed method have it. */
        requirement?: string;
        /** What the method should do in the case the question is about, if the developer picks this answer. */
        expected?: string;
        /** What happens in the situation the question is about, if this answer applies. In the words of the model. */
        outcome?: string;
        /** Whose behavior this answer keeps, for a question about a change. */
        version?: "earlier" | "current";
        /** The rule without and the example that follows it, so that a reason fits in between. Only used while asking. */
        rule?: string;
        example?: string;
        /** Picking this answer confirms the earlier decision the question is about. */
        keepsEarlier?: boolean;
        /** What later code is searched for when this answer was picked, in words and as it is saved, and what that search shows today. */
        check?: SavedCheck & { looksFor: string; today: string; why: string };
    };

export type RawQuestion =
    Omit<z.infer<typeof RawQuestionSchema>, "options"> & { options: RawAnswer[] };

export type RawResponse =
    z.infer<typeof RawResponseSchema>;