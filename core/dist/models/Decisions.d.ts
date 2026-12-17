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
export type DecisionStatus = "accepted" | "requires-change" | "unresolved";
export interface Decision {
    id: string;
    category: string;
    title: string;
    reason: string;
    source: DecisionSource;
    condition: Condition | null;
    consequence: string;
    status: DecisionStatus;
}
export interface DecisionMemory {
    schemaVersion: number;
    decisions: Decision[];
}
