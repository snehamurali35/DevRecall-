import type { MatchedPatternKnowledge } from "../models/Knowledge.js";
import type { SupportedCheck } from "../ai/ResponseValidator.js";
export declare class KnowledgeLoader {
    private readonly knowledgePath;
    constructor(knowledgePath: string);
    getPatternKnowledge(patternId: string): Promise<MatchedPatternKnowledge[]>;
    getSupportedChecks(): Promise<SupportedCheck[]>;
}
