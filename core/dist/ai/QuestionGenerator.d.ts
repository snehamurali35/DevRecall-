import type { AIProvider } from "./AIProvider.js";
import type { Question } from "./ResponseValidator.js";
import { KnowledgeLoader } from "../knowledge/KnowledgeLoader.js";
import type { AnalyzerOutput, Detection } from "../models/Analysis.js";
export interface GeneratedQuestion {
    detection: Detection;
    question: Question;
    discoveryOrigin?: "catalog" | "ai-discovered";
}
export declare class QuestionGenerator {
    private readonly aiService;
    private readonly knowledgeLoader;
    private readonly promptBuilder;
    private readonly validator;
    constructor(aiService: AIProvider, knowledgeLoader: KnowledgeLoader);
    private isReviewed;
    generate(analyzerOutput: AnalyzerOutput, projectRoot: string, limit?: number): Promise<GeneratedQuestion[]>;
}
