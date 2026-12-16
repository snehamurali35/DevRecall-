import { z } from "zod";
declare const QuestionSchema: z.ZodObject<{
    category: z.ZodString;
    considerationId: z.ZodString;
    question: z.ZodString;
    explanation: z.ZodString;
    options: z.ZodArray<z.ZodObject<{
        label: z.ZodString;
        reason: z.ZodString;
        consequence: z.ZodString;
        disposition: z.ZodEnum<{
            accepted: "accepted";
            "requires-change": "requires-change";
            unresolved: "unresolved";
        }>;
        condition: z.ZodNullable<z.ZodObject<{
            check: z.ZodString;
            operator: z.ZodString;
            expected: z.ZodNumber;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export declare const ResponseSchema: z.ZodObject<{
    questions: z.ZodArray<z.ZodObject<{
        category: z.ZodString;
        considerationId: z.ZodString;
        question: z.ZodString;
        explanation: z.ZodString;
        options: z.ZodArray<z.ZodObject<{
            label: z.ZodString;
            reason: z.ZodString;
            consequence: z.ZodString;
            disposition: z.ZodEnum<{
                accepted: "accepted";
                "requires-change": "requires-change";
                unresolved: "unresolved";
            }>;
            condition: z.ZodNullable<z.ZodObject<{
                check: z.ZodString;
                operator: z.ZodString;
                expected: z.ZodNumber;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export type Question = z.infer<typeof QuestionSchema>;
export interface SupportedCheck {
    checkId: string;
    description: string;
    valueType: string;
    operators: string[];
    requiredContext: string[];
}
export declare class ResponseValidator {
    validate(response: unknown, supportedChecks: SupportedCheck[]): Question[];
}
export {};
