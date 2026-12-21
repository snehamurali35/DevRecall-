import type { DependencyIndex } from "../../dependencies/DependencyIndex.js";
import type { Decision } from "../../models/Decision.js";
import type { InvestigatedSource } from "../Provenance.js";
/**
 * Read-only investigation tools. They expose only bounded, literal-redacted
 * facts already produced by the analyzer, never source text, files or network,
 * and only for methods in the neighbourhood of an anchor under review.
 */
export declare const AGENT_TOOLS: readonly ["callees", "callers", "method_facts", "decisions_for", "find_references", "data_users", "data_readers", "data_writers"];
export type AgentTool = typeof AGENT_TOOLS[number];
export interface AgentAnchor {
    id: string;
    file: string;
    symbol: string;
}
export interface Lookup {
    tool: AgentTool;
    anchor: string;
    symbol: string;
    query?: string;
}
export interface LookupOutcome {
    ok: boolean;
    note: string;
    added: number;
}
export declare class AgentWorkspace {
    private readonly index;
    private readonly decisions;
    private readonly anchors;
    private readonly isFresh?;
    private readonly allowed;
    private readonly extra;
    private readonly freshness;
    private readonly done;
    /**
     * `isFresh` verifies (and may refresh) a linked file before its facts are used, so
     * evidence is never taken from a stale index. Without it, files are trusted as indexed.
     */
    constructor(index: DependencyIndex, decisions: Decision[], anchors: AgentAnchor[], isFresh?: ((file: string) => Promise<boolean>) | undefined);
    /** True when at least one anchor has a resolvable neighbour worth investigating. */
    hasNeighbors(): boolean;
    /**
     * A declared-type call occurrence may exist even without a resolved graph neighbour (for example a
     * repository interface). Same-name matches alone do not justify an investigation: they are too noisy
     * and each investigation costs extra model calls.
     */
    hasReferenceCandidates(): boolean;
    /** Observed names worth offering to the model: only those with a candidate right now. */
    suggestedQueries(anchorId: string, symbol: string): string[];
    referenceQueries(anchorId: string, symbol: string): string[];
    /**
     * No additional model request: if investigation retrieved nothing, try one observed name per anchor.
     * Only declared-type candidates are seeded; a name-only match is never added without the model asking.
     */
    seedEmptyReferences(): Promise<number>;
    dataQueries(anchorId: string, symbol: string): string[];
    /** Seed one candidate shared field per anchor before model tool selection. */
    seedData(): Promise<number>;
    /** Reserve room for model-selected data/call lookups. */
    seedCallers(): Promise<number>;
    allowedSymbols(anchorId: string): string[];
    extraFacts(): Record<string, string[]>;
    /** Provenance aligned index-for-index with extraFacts(). */
    extraSources(): Record<string, InvestigatedSource[]>;
    /** Compact view for the step prompt: id, text and (for references) candidate strength. */
    observations(): {
        id: string;
        text: string;
        match?: "declared-type-candidate" | "same-name-candidate" | undefined;
    }[];
    private fresh;
    run(lookup: Lookup, options?: {
        typedOnly?: boolean;
        maxAdded?: number;
    }): Promise<LookupOutcome>;
    private findData;
    private findReferences;
}
