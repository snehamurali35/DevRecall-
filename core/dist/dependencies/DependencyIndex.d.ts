import type { SourceFacts, MethodFacts, MethodLinks } from "../models/Analysis.js";
import type { Decision, DecisionDependency } from "../models/Decision.js";
type MethodEntry = {
    file: string;
    method: MethodFacts;
    links: MethodLinks;
};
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
    readonly decisionToFiles: Map<string, Set<string>>;
    readonly fileToDecisions: Map<string, Set<string>>;
    constructor(root: string, sources: SourceFacts[]);
    relative(file: string): string | undefined;
    private add;
    update(source: SourceFacts): void;
    private rebuildMethods;
    method(file: string, symbol: string): MethodEntry | undefined;
    contentFingerprint(file: string): string | null | undefined;
    targets(file: string, symbol: string): Target[];
    capture(file: string, symbol: string): DecisionDependency[];
    rebuildDecisions(decisions: Decision[]): void;
    affected(file: string): Set<string>;
}
export {};
