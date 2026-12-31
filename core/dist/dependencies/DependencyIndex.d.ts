import type { SourceFacts, MethodFacts, MethodLinks } from "../models/Analysis.js";
import type { Decision, DecisionDependency } from "../models/Decision.js";
/** Relationship of a decision to a constant in another file, followed by the name the method uses. */
export declare const CONSTANT_PREFIX = "constant:";
export type MethodEntry = {
    file: string;
    method: MethodFacts;
    links: MethodLinks;
};
export type FunctionReference = {
    entry: MethodEntry;
    calls: {
        name: string;
        ordinal: number;
    }[];
    match: "declared-type-candidate" | "same-name-candidate";
};
export declare const isGenericName: (name: string) => boolean;
type Target = MethodEntry & {
    relationship: string;
    contextFiles: string[];
};
export declare function eligibleDecision(d: Decision): boolean;
/** The graph is a conservative candidate graph, not Java symbol resolution. */
export declare class DependencyIndex {
    readonly root: string;
    private readonly sources;
    private readonly methods;
    private readonly lookup;
    private readonly varargs;
    private readonly referencesByName;
    private readonly usersByDataKey;
    readonly decisionToFiles: Map<string, Set<string>>;
    readonly fileToDecisions: Map<string, Set<string>>;
    constructor(root: string, sources: SourceFacts[]);
    relative(file: string): string | undefined;
    private add;
    /** The file as it was last indexed. */
    source(file: string): SourceFacts | undefined;
    /** All files as they were last indexed, by their path in the project. */
    allSources(): [string, SourceFacts][];
    /** The file that declares a type, by its name. */
    sourceOf(type: string): SourceFacts | undefined;
    update(source: SourceFacts): void;
    private rebuildMethods;
    method(file: string, symbol: string): MethodEntry | undefined;
    allMethods(): MethodEntry[];
    contentFingerprint(file: string): string | null | undefined;
    private resolveCall;
    /** Direct callees under the conservative resolution rule; includes same-file methods. */
    callees(file: string, symbol: string): MethodEntry[];
    /** Direct callers: the reverse of callees(). Conservative; may omit callers. */
    callers(file: string, symbol: string): MethodEntry[];
    /** Only names observed in the selected method may be searched; never accept arbitrary source queries. */
    referenceQueries(file: string, symbol: string): string[];
    /** Observed names that currently have at least one candidate under the same rules as references(). */
    referenceQueriesWithHits(file: string, symbol: string): string[];
    /** True when another method calls an observed name on the same declared type and arity. */
    hasTypedReferences(file: string, symbol: string): boolean;
    /**
     * Project-wide AST call-site lookup. Exact name match (not a substring or runtime
     * dispatch claim). Prefer declared-type/arity candidates and identical call
     * spellings; retain unresolved same-name candidates for exploratory retrieval, except for
     * generic names, which only match on a declared type. `typedOnly` drops all same-name matches.
     */
    references(file: string, symbol: string, name: string, limit?: number, typedOnly?: boolean): FunctionReference[];
    dataQueries(file: string, symbol: string): string[];
    dataUsers(key: string, mode?: "all" | "read" | "write"): MethodEntry[];
    dataTargets(decision: Decision): Target[];
    captureData(decision: Decision): DecisionDependency[];
    targets(file: string, symbol: string): Target[];
    capture(file: string, symbol: string): DecisionDependency[];
    constant(key: string): {
        file: string;
        value: string;
    } | undefined;
    /** Constants the method takes from other files. Their value is recorded, so a later change can be seen. */
    captureConstants(file: string, symbol: string): DecisionDependency[];
    rebuildDecisions(decisions: Decision[]): void;
    affected(file: string): Set<string>;
}
export {};
