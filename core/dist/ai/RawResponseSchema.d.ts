import { z } from "zod";
import type { SavedCheck } from "../discovery/CodeChecks.js";
export declare const ProposedConditionSchema: z.ZodObject<{
    check: z.ZodString;
    operator: z.ZodString;
    expected: z.ZodUnion<readonly [z.ZodNumber, z.ZodBoolean]>;
    target: z.ZodOptional<z.ZodNullable<z.ZodObject<{
        annotation: z.ZodString;
    }, z.core.$strict>>>;
}, z.core.$strict>;
export declare const RawAnswerSchema: z.ZodObject<{
    label: z.ZodString;
    reason: z.ZodString;
    consequence: z.ZodString;
    currentCodeImpact: z.ZodString;
    proposedCondition: z.ZodNullable<z.ZodObject<{
        check: z.ZodString;
        operator: z.ZodString;
        expected: z.ZodUnion<readonly [z.ZodNumber, z.ZodBoolean]>;
        target: z.ZodOptional<z.ZodNullable<z.ZodObject<{
            annotation: z.ZodString;
        }, z.core.$strict>>>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export declare const RawQuestionSchema: z.ZodObject<{
    category: z.ZodString;
    considerationId: z.ZodString;
    question: z.ZodString;
    explanation: z.ZodString;
    options: z.ZodArray<z.ZodObject<{
        label: z.ZodString;
        reason: z.ZodString;
        consequence: z.ZodString;
        currentCodeImpact: z.ZodString;
        proposedCondition: z.ZodNullable<z.ZodObject<{
            check: z.ZodString;
            operator: z.ZodString;
            expected: z.ZodUnion<readonly [z.ZodNumber, z.ZodBoolean]>;
            target: z.ZodOptional<z.ZodNullable<z.ZodObject<{
                annotation: z.ZodString;
            }, z.core.$strict>>>;
        }, z.core.$strict>>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export declare const RawResponseSchema: z.ZodObject<{
    questions: z.ZodArray<z.ZodObject<{
        category: z.ZodString;
        considerationId: z.ZodString;
        question: z.ZodString;
        explanation: z.ZodString;
        options: z.ZodArray<z.ZodObject<{
            label: z.ZodString;
            reason: z.ZodString;
            consequence: z.ZodString;
            currentCodeImpact: z.ZodString;
            proposedCondition: z.ZodNullable<z.ZodObject<{
                check: z.ZodString;
                operator: z.ZodString;
                expected: z.ZodUnion<readonly [z.ZodNumber, z.ZodBoolean]>;
                target: z.ZodOptional<z.ZodNullable<z.ZodObject<{
                    annotation: z.ZodString;
                }, z.core.$strict>>>;
            }, z.core.$strict>>;
        }, z.core.$strict>>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export type RawAnswer = z.infer<typeof RawAnswerSchema> & {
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
    check?: SavedCheck & {
        looksFor: string;
        today: string;
        why: string;
    };
};
export type RawQuestion = Omit<z.infer<typeof RawQuestionSchema>, "options"> & {
    options: RawAnswer[];
};
export type RawResponse = z.infer<typeof RawResponseSchema>;
