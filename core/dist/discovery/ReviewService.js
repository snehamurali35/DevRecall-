import { QuestionGenerator } from "../ai/QuestionGenerator.js";
import { DiscoveryService } from "./DiscoveryService.js";
import { AgenticDiscoveryService } from "./agent/AgenticDiscoveryService.js";
/** Preserve catalog path; reserve a slot for open-ended discovery when enabled. */
export class ReviewService {
    catalogProvider;
    knowledge;
    localDiscoveryProvider;
    agentic;
    constructor(catalogProvider, knowledge, localDiscoveryProvider, 
    /** Opt-in investigation step that gathers cross-method evidence before discovery. */
    agentic) {
        this.catalogProvider = catalogProvider;
        this.knowledge = knowledge;
        this.localDiscoveryProvider = localDiscoveryProvider;
        this.agentic = agentic;
    }
    async generate(output, root) {
        let catalog = [];
        let catalogError;
        try {
            catalog = await new QuestionGenerator(this.catalogProvider, this.knowledge)
                .generate(output, root, this.localDiscoveryProvider ? 2 : 3);
        }
        catch (error) {
            if (!this.localDiscoveryProvider)
                throw error;
            catalogError = error;
            console.warn("DevRecall catalog review failed; attempting local discovery.", String(error));
        }
        if (!this.localDiscoveryProvider)
            return catalog;
        try {
            const checks = await this.knowledge.getSupportedChecks();
            const discoveries = this.agentic
                ? await new AgenticDiscoveryService(this.localDiscoveryProvider, this.agentic)
                    .generate(output, root, checks, catalog, 3 - catalog.length)
                : await new DiscoveryService(this.localDiscoveryProvider)
                    .generate(output, root, checks, catalog, 3 - catalog.length);
            return [...catalog, ...discoveries];
        }
        catch (error) {
            if (!catalog.length)
                throw catalogError ?? error;
            console.warn("DevRecall local discovery failed; preserving catalog questions.", String(error));
            return catalog;
        }
    }
}
