export type Expr = {
    kind: "const";
    value: boolean;
} | {
    kind: "unknown";
} | {
    kind: "atom";
    name: string;
} | {
    kind: "not";
    of: Expr;
} | {
    kind: "and" | "or";
    left: Expr;
    right: Expr;
};
export declare const LOGIC_COMPLETE = "Boolean logic coverage: complete";
export declare function formatExpr(e: Expr): string;
/** Inverse of formatExpr. Anything malformed is unknown. */
export declare function parseExpr(text: string): Expr;
export declare function atomsOf(e: Expr, into?: Set<string>): Set<string>;
/** Three-valued evaluation: undefined means the assumptions do not settle the outcome. */
export declare function evaluate(e: Expr, assume: ReadonlyMap<string, boolean>): boolean | undefined;
export interface LogicComparison {
    outcome: "changed" | "same" | "undetermined";
    /** Smallest assumptions found under which the two versions provably differ. */
    witness?: Map<string, boolean>;
    before?: boolean;
    after?: boolean;
}
/** Exhaustive over the conditions involved, up to a small bound. */
export declare function compareExpr(before: Expr, after: Expr): LogicComparison;
/** Complete assignments under which the versions differ; empty when there are too many to be readable. */
export declare function differingCases(before: Expr, after: Expr, limit?: number): {
    assume: Map<string, boolean>;
    before: boolean;
    after: boolean;
}[];
/** Bounded facts stored with a decision's baseline, so later versions can be compared to it. */
export declare function logicFacts(shape: string[] | undefined, complete: boolean | undefined): string[];
export declare const isLogicFact: (text: string) => boolean;
/**
 * Baselines saved before these facts existed still hold the syntax they are derived from.
 * Rebuild them only when that syntax is provably whole.
 */
export declare function withLogicFacts(facts: string[]): string[];
/** The syntax shape held in bounded facts, or undefined when it may have been cut. */
export declare function storedShape(facts: string[]): string[] | undefined;
/** Calls and their reach conditions in each version, for calls observed in both. */
export interface ReachPair {
    call: string;
    before: Expr;
    after: Expr;
    textChanged: boolean;
}
export interface ValueChange {
    slot: string;
    before?: string;
    after?: string;
    text: string;
}
export interface LogicDelta {
    reach: ReachPair[];
    values: ValueChange[];
}
/** Undefined when either version lacks complete logic facts: that is missing coverage, not a change. */
export declare function compareLogic(baseline: string[], current: string[]): LogicDelta | undefined;
