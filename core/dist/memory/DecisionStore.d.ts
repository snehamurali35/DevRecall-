import type { Decision, DecisionMemory } from "../models/Decision.js";
export declare class DecisionStore {
    private static readonly writes;
    private readonly filePath;
    constructor(projectRoot: string);
    load(): Promise<DecisionMemory>;
    save(decision: Decision): Promise<void>;
    /** Records a new intent and retires the one it replaces, in a single write. The old one stays readable as history. */
    replace(decision: Decision, earlierId: string): Promise<void>;
    /** The developer was asked again after a change and decided the same. */
    confirmAgain(id: string, note: string): Promise<void>;
    /** Replaces the decisions with an edited copy of what is stored now. */
    update(edit: (decisions: Decision[]) => Decision[]): Promise<void>;
    /** Serialize writes within this extension/core process. Not a multi-process lock. */
    private queued;
    private append;
    private write;
}
