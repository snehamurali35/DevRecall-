import type { AnalyzerOutput } from "../models/Analysis.js";
import type { AIProvider } from "../ai/AIProvider.js";
import { type GeneratedQuestion } from "../ai/QuestionGenerator.js";
import { KnowledgeLoader } from "../knowledge/KnowledgeLoader.js";
/** Preserve catalog path; reserve a slot for open-ended discovery when enabled. */
export declare class ReviewService {
    private readonly catalogProvider;
    private readonly knowledge;
    private readonly localDiscoveryProvider?;
    constructor(catalogProvider: AIProvider, knowledge: KnowledgeLoader, localDiscoveryProvider?: AIProvider | undefined);
    generate(output: AnalyzerOutput, root: string): Promise<GeneratedQuestion[]>;
}
