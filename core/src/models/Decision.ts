export interface Condition {
    check: string;
    operator: string;
    expected: number;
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
    | "unresolved";

export interface Decision {
    id: string;
    category: string;
    title: string;
    reason: string;
    source: DecisionSource;
    condition: Condition | null;
    consequence: string;
    status: DecisionStatus;
    considerationId?: string;
}

export interface DecisionMemory {
    schemaVersion: number;
    decisions: Decision[];
}