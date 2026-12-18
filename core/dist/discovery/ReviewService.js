import { QuestionGenerator } from "../ai/QuestionGenerator.js";
import { DiscoveryService } from "./DiscoveryService.js";
/** Preserve catalog path; reserve a slot for open-ended discovery when enabled. */
export class ReviewService {
    catalogProvider;
    knowledge;
    localDiscoveryProvider;
    constructor(catalogProvider, knowledge, localDiscoveryProvider) {
        this.catalogProvider = catalogProvider;
        this.knowledge = knowledge;
        this.localDiscoveryProvider = localDiscoveryProvider;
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
            const discoveries = await new DiscoveryService(this.localDiscoveryProvider).generate(output, root, await this.knowledge.getSupportedChecks(), catalog, 3 - catalog.length);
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
