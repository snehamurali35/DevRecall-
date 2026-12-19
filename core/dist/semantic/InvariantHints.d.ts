export type InvariantKind = "CARDINALITY" | "ORDERING" | "GUARD" | "ATOMICITY" | "RESOURCE" | "ERROR_HANDLING";
export declare function classifyIntent(intent: string): InvariantKind[];
export declare const checklistFor: (kinds: InvariantKind[]) => string[];
