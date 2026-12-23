export interface Condition {
    check: string;
    operator: string;
    expected: number | boolean;
    target?: { annotation: string } | null;
}

export interface DecisionSource {
    file: string;
    symbol: string;
    fingerprint: string;
    patternId: string;
}

/**
 * accepted = developer-confirmed intent (not proof that the code satisfies it).
 * requires-change is retained for compatibility with existing decision files.
 */
export type DecisionStatus =
    | "accepted"
    | "requires-change"
    | "unresolved"
    | "dismissed"
    /** The developer decided differently later. Kept as history, no longer checked. */
    | "superseded";

export interface SemanticBaseline {
    methodFingerprint: string;
    facts: string[];
    /** Whole redacted syntax of the method, when the analyzer could represent it. */
    semanticShape?: string[] | null;
}

export interface DecisionDependency extends SemanticBaseline {
    file: string;
    symbol: string;
    relationship: string;
    /** For investigated dependencies reached through another linked method rather than the anchor itself. */
    via?: { file: string; symbol: string };
}

export interface Decision {
    id: string;
    category: string;
    title: string;
    reason: string;
    source: DecisionSource;
    condition: Condition | null;
    consequence: string;
    status: DecisionStatus;
    considerationId?: string | null;
    // Additive fields; old records are not silently interpreted as new requirements.
    requirement?: string | null;
    assumption?: string | null;
    discoveryOrigin?: "catalog" | "ai-discovered" | "manual" | null;
    evidence?: string[] | null;
    semanticBaseline?: SemanticBaseline | null;
    dependencies?: DecisionDependency[] | null;
    /** Confirmed concern citations identify candidate data keys, not verified storage identities. */
    dataKeys?: string[] | null;
}

export interface DecisionMemory {
    schemaVersion: number;
    decisions: Decision[];
}