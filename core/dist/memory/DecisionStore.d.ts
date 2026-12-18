import type { Decision, DecisionMemory } from "../models/Decision.js";
export declare class DecisionStore {
    private static readonly writes;
    private readonly filePath;
    constructor(projectRoot: string);
    load(): Promise<DecisionMemory>;
    /** Serialize writes within this extension/core process. Not a multi-process lock. */
    save(decision: Decision): Promise<void>;
    private append;
}
