export const INVESTIGATED_PREFIX = "investigated:";
export const isInvestigatedDependency = (d) => d.relationship.startsWith(INVESTIGATED_PREFIX);
const isStrings = (v) => Array.isArray(v) && v.every(x => typeof x === "string");
/** Defensive read of the provenance attached to a generated question. */
export function investigatedSources(question) {
    const raw = question.detection.evidence?.investigated;
    if (!Array.isArray(raw))
        return [];
    return raw.filter((s) => Boolean(s) && typeof s === "object" &&
        (s.kind === "method" || s.kind === "decision") && typeof s.file === "string" &&
        typeof s.symbol === "string" && typeof s.relationship === "string" && isStrings(s.cited) &&
        (s.kind === "decision" ? typeof s.decisionKey === "string" && typeof s.decisionId === "string"
            : typeof s.methodFingerprint === "string" && isStrings(s.facts)));
}
/**
 * Method provenance becomes a dependency of the confirmed decision, so the existing
 * file-to-decision map treats these files as candidates for future historical review.
 */
export function dependenciesFromInvestigation(question) {
    // Same-name matches are retrieval hints. Only declared-type candidates become stored
    // dependencies, so an unrelated method that merely shares a call name never triggers reviews.
    return investigatedSources(question)
        .filter(s => s.kind === "method" && !(s.relationship === "reference" && s.referenceMatch !== "declared-type-candidate"))
        .map(s => ({
        file: s.file, symbol: s.symbol, relationship: INVESTIGATED_PREFIX + s.relationship +
            (s.relationship === "reference" && s.referenceName ? ":" + s.referenceName : s.relationship === "data" && s.dataKey ? ":" + s.dataKey : ""),
        methodFingerprint: s.methodFingerprint, facts: s.facts, ...(s.via ? { via: s.via } : {})
    }));
}
/**
 * One dependency per method. Resolved captures (the callee walk) win on identity, then the
 * investigated caller/callee/method links, and a name-based reference only when nothing stronger
 * already describes that method; the stronger relationship gives a more precise review.
 */
export function mergeDependencies(captured, investigated) {
    const key = (d) => JSON.stringify([d.file, d.symbol]);
    const weak = (d) => d.relationship.startsWith(INVESTIGATED_PREFIX + "reference:") ? 1 : 0;
    const merged = new Map();
    for (const d of [...captured.filter(d => d.relationship.startsWith(INVESTIGATED_PREFIX + "data:")), ...investigated.filter(d => d.relationship.startsWith(INVESTIGATED_PREFIX + "data:")), ...captured, ...[...investigated].sort((a, b) => weak(a) - weak(b))]) {
        if (!merged.has(key(d)))
            merged.set(key(d), d);
    }
    return [...merged.values()];
}
