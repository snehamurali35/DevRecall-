import type { RawQuestion } from "./RawResponseSchema.js";
import type { MatchedPatternKnowledge } from "../models/Knowledge.js";
export declare class AnswerResolver {
    resolve(rawQuestion: RawQuestion, knowledge: MatchedPatternKnowledge[]): {
        category: string;
        considerationId: string;
        question: string;
        explanation: string;
        options: {
            answerId: any;
            label: string;
            reason: string;
            consequence: string;
            meaning: any;
            disposition: any;
            condition: any;
        }[];
    };
}
