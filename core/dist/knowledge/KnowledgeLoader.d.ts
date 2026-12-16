export declare class KnowledgeLoader {
    private readonly knowledgePath;
    constructor(knowledgePath: string);
    getPatternKnowledge(patternId: string): Promise<any[]>;
    getSupportedChecks(): Promise<any>;
}
