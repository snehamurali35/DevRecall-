import type { SemanticEvidence } from "./SemanticEvidence.js";
import type { Decision } from "../models/Decision.js";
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
/**
 * What the change itself is about: the names in conditions, calls and values that are different now. `reached` holds the calls that
 * are only made in other cases because of that. `whole` is false when something else changed as well or could not be read.
 */
export declare function changeSubject(before: readonly string[], after: readonly string[]): {
    names: Set<string>;
    dropped: Set<string>;
    reached: Set<string>;
    whole: boolean; /** Only written in another way. */
    unchanged: boolean;
};
type Intent = Pick<Decision, "requirement" | "reason" | "dataKeys">;
/** 10: the decision names what changed. 5: it is about the same property. 0: nothing shows that it is concerned. */
export declare function concern(decision: Intent, names: ReadonlySet<string>): number;
/** True when everything the decision speaks of is as before, so that a change which is about something else cannot break it. */
export declare function untouched(decision: Intent, subject: ReturnType<typeof changeSubject>, before: readonly string[]): boolean;
/** Neither the rule nor its reason speaks of these names, in code or in words: "cancelled" for setCancelled. */
export declare function silentAbout(decision: Intent, names: Iterable<string>): boolean;
export {};
