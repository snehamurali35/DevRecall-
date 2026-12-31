import type { SavedCheck } from "../discovery/CodeChecks.js";
export interface Condition {
    check: string;
    operator: string;
    expected: number | boolean;
    target?: {
        annotation: string;
    } | null;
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
export type DecisionStatus = "accepted" | "requires-change" | "unresolved" | "dismissed"
/** The developer decided differently later. Kept as history, no longer checked. */
 | "superseded"
/** A clear rule read from the code, which nobody confirmed. A change against it gives a note, never a warning. */
 | "observed";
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
    via?: {
        file: string;
        symbol: string;
    };
}
/** Historical record of what the developer actually saw and selected. Alternatives and
 * AI assessments are provenance, never confirmed requirements. */
export interface DiscoveryContext {
    question: string;
    explanation: string;
    lineNumber: number;
    alternatives: {
        label: string;
        reason: string;
        requirement?: string;
        consequence: string;
        currentCodeImpact: string;
        proposedCondition: Condition | null;
        expected?: string;
    }[];
    selected: {
        label: string;
        reason: string;
        requirement?: string;
        expected?: string;
        consequence: string;
        currentCodeImpact: string;
        condition: Condition | null;
        intentConfirmed: boolean;
    };
    citations: {
        id: string;
        text: string;
        origin?: {
            file: string;
            symbol: string;
            relationship?: string;
            dataKey?: string;
        };
    }[];
    example?: {
        inputs: string;
        result: string;
        before?: string;
        expected?: string;
    };
}
/** One thing a method does, with every condition on the way there and the statements its values come from. */
export interface GovernedStep {
    key: string;
    action: string;
    when: string[];
    feeds?: string[]; /** Where it stood in the file, when that is certain. */
    line?: number;
}
/** The operations a decision is about. Everything else in the method belongs to other decisions. */
export interface DecisionScope {
    /** False when it is not certain which code the decision governs. Then it is reviewed as a whole. */
    resolved: boolean;
    unresolved?: string;
    subjects: GovernedStep[];
    /** What its conditions and values are read from. */
    inputs: string[];
    /** Shared properties it works with, which other methods may set. */
    data: string[];
    /** Where the result ends up together with that of other decisions, such as a returned list. It connects them and is not what this one is about. */
    collectedIn?: string[];
    /** What else the method did. That belongs to other decisions. */
    others: string[];
}
/**
 * The part a method around the decision plays for it. guard: decides whether the governed code runs. producer: supplies a value it works with.
 * consumer: carries on with its result. configuration: a set value it depends on. context: only looked at to understand the decision.
 */
export interface DecisionLink {
    role: "guard" | "producer" | "consumer" | "configuration" | "context";
    file: string;
    symbol: string;
    why: string;
}
/** An answer the developer could choose from. */
export interface DecisionAlternative {
    label: string;
    requirement: string;
    consequence: string;
    selected: boolean;
    /** What this answer means in the situation the question was about. */
    outcome?: string;
    /** What the method has to do in the example, when this answer is meant. */
    expected?: string;
    /** The code that does what this answer says: the one the question was about, or the one before the change. Missing for an answer neither does. */
    implementation?: "current" | "earlier";
    /** What the model said about whether the code did this. */
    modelSaysImplemented?: boolean;
}
/** What the method did on one example input, and whether the decided operation was part of it. */
export interface ExpectedBehavior {
    inputs: string;
    result: string;
    before?: string;
    happens?: boolean;
}
/** A question the agent looked into; with `code` the function it wrote for that, run in the sandbox with `inputs`. */
export interface InvestigationStep {
    question: string;
    code?: string;
    inputs?: Record<string, string>;
    outcome: string;
}
/** How a decision came about, what it governs, and whether the code followed it at that time. The requirement itself is the source of truth. */
export interface DecisionContract {
    version: 1;
    decidedAt: string;
    /** What the developer selected, and the reason that came with it. */
    intent: {
        label: string;
        rule: string;
        rationale?: string;
    };
    discovery: {
        /** The choice in the logic that raised the question. */
        concern: string;
        question: string;
        explanation: string;
        alternatives: DecisionAlternative[];
        /** Functions written to look into it, and what they found. */
        investigation: InvestigationStep[];
        /** The facts the question was based on, with the method they come from when that is another one. */
        evidence: {
            text: string;
            file?: string;
            symbol?: string;
            relationship?: string;
        }[];
        /** What the method did on example inputs. */
        behavior: ExpectedBehavior[];
        replaces?: string;
        /** The other decisions of the same change. Those that were saved have the same id. */
        change?: {
            id: string;
            topic: string;
            topics: string[];
            places: string[];
        };
    };
    scope: DecisionScope;
    /** Missing when the methods around it were not known when it was saved. */
    links?: DecisionLink[];
    baseline: {
        /** From a run of the code or its exact condition; "unknown" when neither shows it. What the model says does not count. */
        assessment: "satisfied" | "violated" | "unknown";
        why: string;
    };
    /** The code as it was written when the decision was made. It is a record, not the rule. */
    implementation: {
        /** The statement the question was about. */
        detail?: string;
        method?: string;
        location?: {
            file: string;
            symbol: string;
            startLine: number;
            endLine: number;
        };
        /** The version before the change, when the question was about a change. */
        earlier?: string;
    };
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
    requirement?: string | null;
    assumption?: string | null;
    discoveryOrigin?: "catalog" | "ai-discovered" | "manual" | null;
    evidence?: string[] | null;
    semanticBaseline?: SemanticBaseline | null;
    dependencies?: DecisionDependency[] | null;
    /** Confirmed concern citations identify candidate data keys, not verified storage identities. */
    dataKeys?: string[] | null;
    discoveryContext?: DiscoveryContext | null;
    /** Missing in decisions recorded before contracts existed. */
    contract?: DecisionContract | null;
    /** What later versions of the code are searched for, and the lines it rested on. */
    check?: SavedCheck | null;
}
export interface DecisionMemory {
    schemaVersion: number;
    decisions: Decision[];
}
