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
    via?: { file: string; symbol: string };
    /** Method sources: fingerprint and full lexical facts when the question was generated. */
    methodFingerprint?: string;
    facts?: string[];
    /** Decision sources: semanticDecisionKey when retrieved. */
    decisionId?: string;
    decisionKey?: string;
    /** The retrieved fact texts the question actually cited. */
    cited: string[];
}

export const INVESTIGATED_PREFIX = "investigated:";
export const isInvestigatedDependency = (d: DecisionDependency) => d.relationship.startsWith(INVESTIGATED_PREFIX);

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");

/** Defensive read of the provenance attached to a generated question. */
export function investigatedSources(question: GeneratedQuestion): InvestigatedSource[] {
    const raw = question.detection.evidence?.investigated;
    if (!Array.isArray(raw)) return [];
    return raw.filter((s): s is InvestigatedSource => Boolean(s) && typeof s === "object" &&
        (s.kind === "method" || s.kind === "decision") && typeof s.file === "string" &&
        typeof s.symbol === "string" && typeof s.relationship === "string" && isStrings(s.cited) &&
        (s.kind === "decision" ? typeof s.decisionKey === "string" && typeof s.decisionId === "string"
            : typeof s.methodFingerprint === "string" && isStrings(s.facts)));
}

/**
 * Method provenance becomes a dependency of the confirmed decision, so the existing
 * file-to-decision map treats these files as candidates for future historical review.
 */
export function dependenciesFromInvestigation(question: GeneratedQuestion): DecisionDependency[] {
    // Same-name matches are retrieval hints. Only declared-type candidates become stored
    // dependencies, so an unrelated method that merely shares a call name never triggers reviews.
    return investigatedSources(question)
        .filter(s => s.kind === "method" && !(s.relationship === "reference" && s.referenceMatch !== "declared-type-candidate"))
        .map(s => ({
            file: s.file, symbol: s.symbol, relationship: INVESTIGATED_PREFIX + s.relationship +
                (s.relationship === "reference" && s.referenceName ? ":" + s.referenceName : s.relationship === "data" && s.dataKey ? ":" + s.dataKey : ""),
            methodFingerprint: s.methodFingerprint!, facts: s.facts!, ...(s.via ? { via: s.via } : {})
        }));
}

/**
 * One dependency per method. Resolved captures (the callee walk) win on identity, then the
 * investigated caller/callee/method links, and a name-based reference only when nothing stronger
 * already describes that method; the stronger relationship gives a more precise review.
 */
export function mergeDependencies(captured: DecisionDependency[], investigated: DecisionDependency[]): DecisionDependency[] {
    const key = (d: DecisionDependency) => JSON.stringify([d.file,d.symbol]);
    const weak = (d: DecisionDependency) => d.relationship.startsWith(INVESTIGATED_PREFIX + "reference:") ? 1 : 0;
    const merged = new Map<string,DecisionDependency>();
    for (const d of [...captured.filter(d=>d.relationship.startsWith(INVESTIGATED_PREFIX+"data:")), ...investigated.filter(d=>d.relationship.startsWith(INVESTIGATED_PREFIX+"data:")), ...captured, ...[...investigated].sort((a,b) => weak(a) - weak(b))]) {
        if (!merged.has(key(d))) merged.set(key(d),d);
    }
    return [...merged.values()];
}
