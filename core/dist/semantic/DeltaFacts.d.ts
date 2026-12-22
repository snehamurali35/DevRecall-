import type { SemanticEvidence } from "./SemanticEvidence.js";
/** Intent-relevant operation names: whole dotted identifiers only. */
export declare function intentOperations(intent: string): string[];
export declare function mentionsOperation(text: string, op: string): boolean;
/** Observed before/after facts, not execution guarantees. */
export declare function deltaFacts(baseline: string[], current: string[], intent: string, limit?: number): string[];
export declare function toDeltaEvidence(texts: string[]): SemanticEvidence[];
/** Shared by direct and cross-file reviews. Older and incomplete snapshots
 * never treat newly available context or missing context as a code change. */
export declare function compareFacts(recorded: string[], current: string[], intent: string, constants?: string[]): {
    added: string[];
    removed: string[];
    delta: SemanticEvidence[];
    logic: import("./LogicModel.js").LogicDelta | undefined;
    hasVisibleChange: boolean;
};
