export type InvariantKind = "CARDINALITY" | "ORDERING" | "GUARD" | "ATOMICITY" | "RESOURCE" | "ERROR_HANDLING";

const RULES: [InvariantKind, RegExp][] = [
    ["CARDINALITY", /\b(at most once|exactly once|only once|once per|more than once|twice|duplicate|repeated?|idempotent|at least once)\b/i],
    ["ORDERING", /\b(before|after|prior to|only after|first|then|precede[sd]?|follow(?:s|ed)? by)\b/i],
    ["GUARD", /\b(unless|only if|only when|if and only if|requires?|must be (?:approved|authori[sz]ed|owner)|approv\w*|authori[sz]\w*|permission|owner\w*|checked?)\b/i],
    ["ATOMICITY", /\b(atomic\w*|transaction\w*|together|rollback|all or nothing|consistent)\b/i],
    ["RESOURCE", /\b(close[sd]?|release[sd]?|leak\w*|free[sd]?|cleanup|clean up)\b/i],
    ["ERROR_HANDLING", /\b(swallow\w*|fail(?:s|ure)?|retry|retries|exception|completes? normally|rethrow\w*)\b/i]
];

const CHECKLIST: Record<InvariantKind, string> = {
    CARDINALITY: "Compare 'Call count changed' deltas and call counts for the named operations; consider exclusive branches in 'Call context'.",
    ORDERING: "Compare 'Lexical first-call order changed' deltas and lexical call order; check whether the earlier step is in a try/catch/finally.",
    GUARD: "Find 'Call context' for the guarded operation: look for an if-then condition or after-early-exit condition naming the required check; treat context changes as review signals, not proof of a missing runtime guard.",
    ATOMICITY: "Look for transaction/synchronized annotations or context, and whether related writes remain in one scope.",
    RESOURCE: "Look for matched acquire/release calls and whether release sits in a finally block.",
    ERROR_HANDLING: "Look at catch/finally context around the named calls and whether failure still stops later steps."
};

export function classifyIntent(intent: string): InvariantKind[] {
    return RULES.filter(([, re]) => re.test(intent)).map(([kind]) => kind);
}

export const checklistFor = (kinds: InvariantKind[]): string[] => kinds.map(kind => kind + ": " + CHECKLIST[kind]);
