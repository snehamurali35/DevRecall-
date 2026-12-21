import type { AnalyzerOutput } from "../models/Analysis.js";
import type { AIProvider } from "../ai/AIProvider.js";
import { type GeneratedQuestion } from "../ai/QuestionGenerator.js";
import { KnowledgeLoader } from "../knowledge/KnowledgeLoader.js";
import { type AgenticOptions } from "./agent/AgenticDiscoveryService.js";
/** Preserve catalog and open discovery. Each method batch has an output budget, not a global file cap. */
export declare class ReviewService {
    private readonly catalogProvider;
    private readonly knowledge;
    private readonly localDiscoveryProvider?;
    /** Opt-in investigation step that gathers cross-method evidence before discovery. */
    private readonly agentic?;
    constructor(catalogProvider: AIProvider, knowledge: KnowledgeLoader, localDiscoveryProvider?: AIProvider | undefined, 
    /** Opt-in investigation step that gathers cross-method evidence before discovery. */
    agentic?: AgenticOptions | undefined);
    generate(output: AnalyzerOutput, root: string): Promise<GeneratedQuestion[]>;
}
