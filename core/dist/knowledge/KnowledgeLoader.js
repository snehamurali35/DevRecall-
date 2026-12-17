import path from "node:path";
import { readdir, readFile } from "node:fs/promises";
export class KnowledgeLoader {
    knowledgePath;
    constructor(knowledgePath) {
        this.knowledgePath = knowledgePath;
    }
    async getPatternKnowledge(patternId) {
        const files = await readdir(this.knowledgePath);
        const matches = [];
        for (const file of files) {
            if (!file.endsWith(".json") ||
                file === "supported-checks.json") {
                continue;
            }
            const filePath = path.join(this.knowledgePath, file);
            const content = await readFile(filePath, "utf-8");
            const knowledge = JSON.parse(content);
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
    async getSupportedChecks() {
        const filePath = path.join(this.knowledgePath, "supported-checks.json");
        const content = await readFile(filePath, "utf-8");
        const registry = JSON.parse(content);
        return registry.checks;
    }
}
