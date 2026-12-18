import { z } from "zod";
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
export type RawAnswer = z.infer<typeof RawAnswerSchema>;
export type RawQuestion = z.infer<typeof RawQuestionSchema>;
export type RawResponse = z.infer<typeof RawResponseSchema>;
