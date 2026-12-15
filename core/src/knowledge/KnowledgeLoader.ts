import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export class KnowledgeLoader {

    constructor(private readonly knowledgePath: string) {}

    async getPatternKnowledge(patternId: string) {

        const files = await readdir(this.knowledgePath);

        const matches = [];

        for (const file of files) {

            if (!file.endsWith(".json")) {
                continue;
            }

            if (file === "supported-checks.json") {
                continue;
            }

            const filePath = path.join(
                this.knowledgePath,
                file
            );

            const content = await readFile(filePath, "utf8");
            const knowledge = JSON.parse(content);

            for (const pattern of knowledge.patterns ?? []) {

                if (pattern.patternId === patternId) {

                    matches.push({
                        categoryId: knowledge.categoryId,
                        categoryName: knowledge.categoryName,
                        ...pattern
                    });
                }
            }
        }

        return matches;
    }

    async getSupportedChecks() {

        const filePath = path.join(
            this.knowledgePath,
            "supported-checks.json"
        );

        const content = await readFile(filePath, "utf8");

        return JSON.parse(content).checks;
    }
}