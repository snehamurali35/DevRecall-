import type { AnalyzerOutput } from "../models/Analysis.js";
import type { AIProvider } from "../ai/AIProvider.js";
import { QuestionGenerator, type GeneratedQuestion } from "../ai/QuestionGenerator.js";
import { KnowledgeLoader } from "../knowledge/KnowledgeLoader.js";
import { DiscoveryService } from "./DiscoveryService.js";
import { AgenticDiscoveryService, type AgenticOptions } from "./agent/AgenticDiscoveryService.js";

/** Preserve catalog path; reserve a slot for open-ended discovery when enabled. */
export class ReviewService {
    constructor(
        private readonly catalogProvider: AIProvider,
        private readonly knowledge: KnowledgeLoader,
        private readonly localDiscoveryProvider?: AIProvider,
        /** Opt-in investigation step that gathers cross-method evidence before discovery. */
        private readonly agentic?: AgenticOptions
    ) {}

    async generate(output: AnalyzerOutput, root: string): Promise<GeneratedQuestion[]> {
        let catalog: GeneratedQuestion[] = [];
        let catalogError: unknown;
        try {
            catalog = await new QuestionGenerator(this.catalogProvider,this.knowledge)
                .generate(output,root,this.localDiscoveryProvider ? 2 : 3);
        } catch (error) {
            if (!this.localDiscoveryProvider) throw error;
            catalogError = error;
            console.warn("DevRecall catalog review failed; attempting local discovery.", String(error));
        }
        if (!this.localDiscoveryProvider) return catalog;
        try {
            const checks = await this.knowledge.getSupportedChecks();
            const discoveries = this.agentic
                ? await new AgenticDiscoveryService(this.localDiscoveryProvider,this.agentic)
                    .generate(output, root, checks, catalog, 3 - catalog.length)
                : await new DiscoveryService(this.localDiscoveryProvider)
                    .generate(output, root, checks, catalog, 3 - catalog.length);
            return [...catalog,...discoveries];
        } catch (error) {
            if (!catalog.length) throw catalogError ?? error;
            console.warn("DevRecall local discovery failed; preserving catalog questions.", String(error));
            return catalog;
        }
    }
}
