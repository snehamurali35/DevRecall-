import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { DecisionDependency } from "../models/Decision.js";
/**
 * Structured provenance for evidence an investigation retrieved. Text alone cannot tell
 * the system which files a confirmed decision depends on; this record can.
 */
export interface InvestigatedSource {
    kind: "method" | "decision";
    relationship: "callee" | "caller" | "method" | "decision" | "reference" | "data";
    dataKey?: string;
    /** Exact function name searched and the strength of the candidate link. */
    referenceName?: string;
    referenceMatch?: "declared-type-candidate" | "same-name-candidate";
    file: string;
    symbol: string;
    /** The linked method this was found through; absent when found directly from the anchor. */
    via?: {
        file: string;
        symbol: string;
    };
    /** Method sources: fingerprint and full lexical facts when the question was generated. */
    methodFingerprint?: string;
    facts?: string[];
    /** Decision sources: semanticDecisionKey when retrieved. */
    decisionId?: string;
    decisionKey?: string;
    /** The retrieved fact texts the question actually cited. */
    cited: string[];
}
export declare const INVESTIGATED_PREFIX = "investigated:";
export declare const isInvestigatedDependency: (d: DecisionDependency) => boolean;
/** Defensive read of the provenance attached to a generated question. */
export declare function investigatedSources(question: GeneratedQuestion): InvestigatedSource[];
/**
 * Method provenance becomes a dependency of the confirmed decision, so the existing
 * file-to-decision map treats these files as candidates for future historical review.
 */
export declare function dependenciesFromInvestigation(question: GeneratedQuestion): DecisionDependency[];
/**
 * One dependency per method. Resolved captures (the callee walk) win on identity, then the
 * investigated caller/callee/method links, and a name-based reference only when nothing stronger
 * already describes that method; the stronger relationship gives a more precise review.
 */
export declare function mergeDependencies(captured: DecisionDependency[], investigated: DecisionDependency[]): DecisionDependency[];
