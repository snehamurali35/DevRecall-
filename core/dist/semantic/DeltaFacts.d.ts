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
/** Calls whose order among each other is different now. */
export declare function swapped(before: string[], after: string[]): Set<string>;
interface Subject {
    names: Set<string>;
    dropped: Set<string>;
    reached: Set<string>;
    whole: boolean;
    /** Only written in another way. */
    unchanged: boolean;
    /** Names that are in here only because the order is another one. */
    moved: Set<string>;
    /** Names that are in here only because an argument is another one, with the arguments that are gone. */
    passed: Map<string, Set<string>>;
    /** Calls, values and arguments the code no longer has. */
    gone: Set<string>;
    /** The calls behind the names, with the object they are made on. */
    calls: Set<string>;
}
/**
 * What the change itself is about: the names in conditions, calls and values that are different now. `reached` holds what is
 * only done in other cases because of that. `whole` is false when something else changed as well or could not be read.
 */
export declare function changeSubject(before: readonly string[], after: readonly string[]): Subject;
type Intent = Pick<Decision, "requirement" | "reason" | "dataKeys">;
/** 10: the decision names what changed. 5: it is about the same property. 0: nothing shows that it is concerned. */
export declare function concern(decision: Intent, names: ReadonlySet<string>): number;
/** The changed names this rule can be about: another order says nothing to a rule about a condition, another argument nothing to a rule about the order. */
export declare function concerning(decision: Intent, subject: ReturnType<typeof changeSubject>): Set<string>;
/** True when less is different from this version than from the other one: the code went back to it, with something new in it. */
export declare function closer(version: readonly string[], other: readonly string[], now: readonly string[]): boolean;
/** Two pieces of code that ask or do the same kind of thing. The object a call is made on may well stand in both without that. */
export declare function alike(a: string, b: string): boolean;
/**
 * One save can hold several changes. `open` holds the names of those no decision speaks of, `decided` the names of the others.
 * What stands in one condition or statement is one change.
 */
export declare function newParts(before: readonly string[], after: readonly string[], decisions: Intent[]): {
    open: Set<string>;
    decided: Set<string>;
};
/**
 * True when the decision names a constant, such as ActionType.FRIDGE_REPORT, and every statement with it is the same, in the same place.
 * The same call with another constant next to it is another statement.
 */
export declare function statementKept(decision: Intent, subject: ReturnType<typeof changeSubject>, before: readonly string[], after: readonly string[]): boolean;
/** True when everything the decision speaks of is as before, so that a change which is about something else cannot break it. */
export declare function untouched(decision: Intent, subject: ReturnType<typeof changeSubject>, before: readonly string[]): boolean;
/** A rule in business words that speaks of nothing that changed. When calls are reached in other cases now, words alone do not tell. */
export declare const silentOn: (decision: Intent, subject: ReturnType<typeof changeSubject>) => boolean;
/** Neither the rule nor its reason speaks of these names, in code or in words: "cancelled" for setCancelled. */
export declare function silentAbout(decision: Intent, names: Iterable<string>): boolean;
/** Words that stand only in the statements that changed. What the unchanged ones say as well does not tell the two apart. */
export declare function changedWords(before: readonly string[], after: readonly string[]): Set<string>;
export {};
