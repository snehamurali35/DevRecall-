import path from "node:path";
import { readdir, readFile } from "node:fs/promises";

import type {
    KnowledgeCategory,
    MatchedPatternKnowledge
} from "../models/Knowledge.js";

import type {
    SupportedCheck
} from "../ai/ResponseValidator.js";

export class KnowledgeLoader {

    constructor(
        private readonly knowledgePath: string
    ) {}

    async getPatternKnowledge(
        patternId: string
    ): Promise<MatchedPatternKnowledge[]> {

        const files = await readdir(this.knowledgePath);

        const matches: MatchedPatternKnowledge[] = [];

        for (const file of files) {

            if (
                !file.endsWith(".json") ||
                file === "supported-checks.json"
            ) {
                continue;
            }

            const filePath = path.join(
                this.knowledgePath,
                file
            );

            const content = await readFile(
                filePath,
                "utf-8"
            );

            const knowledge: KnowledgeCategory =
                JSON.parse(content);

            for (const pattern of knowledge.patterns) {

                if (pattern.patternId === patternId) {

                    matches.push({
                        ...pattern,
                        categoryId: knowledge.categoryId,
                        categoryName: knowledge.categoryName
                    });
                }
            }
        }

        return matches;
    }

    async getSupportedChecks(): Promise<SupportedCheck[]> {

        const filePath = path.join(
            this.knowledgePath,
            "supported-checks.json"
        );

        const content = await readFile(
            filePath,
            "utf-8"
        );

        const registry = JSON.parse(content);

        return registry.checks;
    }
}