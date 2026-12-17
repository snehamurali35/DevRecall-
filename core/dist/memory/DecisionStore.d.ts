import type { Decision, DecisionMemory } from "../models/Decision.js";
export declare class DecisionStore {
    private readonly filePath;
    constructor(projectRoot: string);
    load(): Promise<DecisionMemory>;
    save(decision: Decision): Promise<void>;
}
