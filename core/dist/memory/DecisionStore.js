import path from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
export class DecisionStore {
    filePath;
    constructor(projectRoot) {
        this.filePath = path.join(projectRoot, "decisions.json");
    }
    async load() {
        try {
            const content = await readFile(this.filePath, "utf-8");
            const memory = JSON.parse(content);
            if (memory.schemaVersion !== 1 ||
                !Array.isArray(memory.decisions)) {
                throw new Error("Invalid decision memory format.");
            }
            return memory;
        }
        catch (error) {
            if (error.code === "ENOENT") {
                return {
                    schemaVersion: 1,
                    decisions: []
                };
            }
            throw error;
        }
    }
    async save(decision) {
        const memory = await this.load();
        memory.decisions.push(decision);
        const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
        await writeFile(tempPath, JSON.stringify(memory, null, 2), "utf-8");
        await rename(tempPath, this.filePath);
    }
}
