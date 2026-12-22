import path from "node:path";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { DISCOVERY_PATTERN } from "../discovery/DiscoveryEvidence.js";
import type { Decision, DecisionMemory } from "../models/Decision.js";

export class DecisionStore {
    private static readonly writes = new Map<string, Promise<void>>();
    private readonly filePath: string;

    constructor(projectRoot: string) {
        this.filePath = path.resolve(projectRoot, "decisions.json");
    }

    async load(): Promise<DecisionMemory> {
        try {
            const memory = JSON.parse(await readFile(this.filePath, "utf-8"));
            if (memory.schemaVersion !== 1 || !Array.isArray(memory.decisions)) {
                throw new Error("Invalid decision memory format.");
            }
            return memory;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return { schemaVersion: 1, decisions: [] };
            }
            throw error;
        }
    }

    async save(decision: Decision): Promise<void> {
        await this.queued(() => this.append(decision));
    }

    /** Replaces the decisions with an edited copy of what is stored now. */
    async update(edit: (decisions: Decision[]) => Decision[]): Promise<void> {
        await this.queued(async () => {
            const memory = await this.load();
            await this.write({ ...memory, decisions: edit(memory.decisions) });
        });
    }

    /** Serialize writes within this extension/core process. Not a multi-process lock. */
    private async queued(change: () => Promise<void>): Promise<void> {
        const previous = DecisionStore.writes.get(this.filePath) ?? Promise.resolve();
        const write = previous.catch(() => undefined).then(change);
        DecisionStore.writes.set(this.filePath, write);
        try {
            await write;
        } finally {
            if (DecisionStore.writes.get(this.filePath) === write) {
                DecisionStore.writes.delete(this.filePath);
            }
        }
    }

    private async append(decision: Decision): Promise<void> {
        const memory = await this.load();
        const root = path.dirname(this.filePath);
        // Do not guess which old records without considerationId are equivalent.
        const duplicate = memory.decisions.some(existing =>
            existing.id === decision.id ||
            (!!decision.considerationId &&
                existing.considerationId === decision.considerationId &&
                existing.source.symbol === decision.source.symbol &&
                existing.source.patternId === decision.source.patternId &&
                path.resolve(root, existing.source.file) === path.resolve(root, decision.source.file) &&
                (existing.status === "accepted" ||
                    (existing.status === decision.status &&
                        (decision.source.patternId !== DISCOVERY_PATTERN ||
                            existing.source.fingerprint === decision.source.fingerprint))))
        );
        if (duplicate) {
            throw new Error("This concern already has a recorded decision. Explicit revision is required.");
        }
        // A later accepted answer may resolve an earlier unresolved entry; history is preserved.
        memory.decisions.push(decision);
        await this.write(memory);
    }

    private async write(memory: DecisionMemory): Promise<void> {
        const temporary = `${this.filePath}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, JSON.stringify(memory, null, 2) + "\n", "utf-8");
            await rename(temporary, this.filePath);
        } finally {
            await rm(temporary, { force: true });
        }
    }
}
