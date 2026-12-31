import path from "node:path";
import { createHash } from "node:crypto";
import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import { semanticDecisionKey } from "../semantic/SemanticEvidence.js";
import { investigatedSources } from "./Provenance.js";

export const DISCOVERY_PATTERN = "AI_DISCOVERED_CONCERN";

export function methodFingerprint(method: MethodFacts): string {
    // Exclude line number: an unrelated inserted line must not stale a question.
    // Preserve hashes created before the additional semantic shape fields existed.
    const { lineNumber: _line, semanticShape: _shape, semanticShapeComplete: _complete, parameterNames: _parameters,
        behaviorWithValues: _behavior, constants: _constants, annotationValues: _annotations, settings: _settings, ...facts } = method;
    // Same for property access through loop and try variables, which older analyzers did not report.
    if (facts.dataAccesses?.some(access => access.kind.startsWith("scoped-"))) {
        facts.dataAccesses = facts.dataAccesses.filter(access => !access.kind.startsWith("scoped-"));
    }
    // And for values: the hash of the whole method already changes with them.
    if (facts.dataAccesses) facts.dataAccesses = facts.dataAccesses.map(({ contextWithValues: _context, ...access }) => access);
    return "sha256:" + createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}

/** Like methodFingerprint, but a new value of a constant, a field or an annotation is a change worth asking about too. */
export const discoveryFingerprint = (method: MethodFacts) => methodFingerprint(method) + JSON.stringify([method.constants ?? [], method.annotationValues ?? [], ...method.settings ?? []]);

/** Resolves a linked method as it exists in a fresh project snapshot. */
export interface InvestigationContext {
    method(file: string, symbol: string): MethodFacts | undefined;
}

/**
 * Without `context` only the anchor method is compared (legacy behavior, fine for display).
 * With `context`, every investigated method and remembered decision that supplied evidence
 * must still match what the question was generated from; use it before confirming.
 */
export function isQuestionCurrent(question: GeneratedQuestion, output: AnalyzerOutput,
                                  context?: InvestigationContext): boolean {
    const detection = question.detection;
    if (question.discoveryOrigin === "ai-discovered") {
        const facts = output.analysis.sourceFacts;
        if (!facts || path.resolve(facts.filePath) !== path.resolve(detection.filePath)) return false;
        const matches = facts.methods.filter(method => method.symbol === detection.symbol);
        if (matches.length !== 1 || methodFingerprint(matches[0]) !== detection.evidence.methodFingerprint) return false;
        if (!context) return true;
        return investigatedSources(question).every(source => {
            if (source.kind === "decision") {
                const remembered = output.memory.decisions.find(d => d.id === source.decisionId);
                return Boolean(remembered && semanticDecisionKey(remembered) === source.decisionKey);
            }
            const current = context.method(source.file, source.symbol);
            return Boolean(current && methodFingerprint(current) === source.methodFingerprint);
        });
    }
    return output.analysis.detections.some(current =>
        current.symbol === detection.symbol &&
        current.patternId === detection.patternId &&
        path.resolve(current.filePath) === path.resolve(detection.filePath) &&
        JSON.stringify(current.evidence) === JSON.stringify(detection.evidence)
    );
}

export function isQuestionReviewed(question: GeneratedQuestion, output: AnalyzerOutput, root: string): boolean {
    const detection = question.detection;
    return output.memory.decisions.some(decision => {
        if (decision.source.symbol !== detection.symbol ||
            path.resolve(root, decision.source.file) !== path.resolve(root, detection.filePath)) return false;
        if (question.discoveryOrigin !== "ai-discovered") {
            return decision.status === "accepted" &&
                decision.source.patternId === detection.patternId &&
                decision.considerationId === question.question.considerationId;
        }
        if (decision.source.patternId !== DISCOVERY_PATTERN) return false;
        // Accepted intent survives evidence changes. Other feedback suppresses
        // the same snapshot, not every future implementation.
        if (decision.status === "accepted" &&
            decision.considerationId === question.question.considerationId) return true;
        return ["accepted", "dismissed", "unresolved"].includes(decision.status) &&
            decision.considerationId === question.question.considerationId &&
            decision.source.fingerprint === detection.evidence.methodFingerprint;
    });
}

export function discoveryEligible(output: AnalyzerOutput): boolean {
    return output.analysis.sourceFacts?.methods.some(method => method.hasBody === true) ?? false;
}

export function reviewSignature(output: AnalyzerOutput, enabled: boolean, root: string, file: string): string {
    return JSON.stringify({
        enabled,
        detections: output.analysis.detections.map(d => [d.symbol, d.patternId, d.evidence]),
        methodFingerprints: enabled ? output.analysis.sourceFacts?.methods.map(discoveryFingerprint) : undefined,
        // A newly confirmed or dismissed concern changes the review context.
        memory: output.memory.decisions.filter(d => d.status !== "observed" &&
            path.resolve(root, d.source.file) === path.resolve(root, file)
        ).map(d => [d.id, d.status, d.considerationId, d.source.fingerprint])
    });
}

/** Project-local feedback statistics, not a global learned rule or cross-project data. */
export function summarizeDiscoveryFeedback(output: AnalyzerOutput) {
    const groups = new Map<string, { concernKey: string; confirmed: number; dismissed: number; unresolved: number }>();
    for (const d of output.memory.decisions) {
        if (d.source.patternId !== DISCOVERY_PATTERN || !d.considerationId) continue;
        const key = d.considerationId;
        const item = groups.get(key) ?? { concernKey:key, confirmed:0, dismissed:0, unresolved:0 };
        if (d.status === "accepted") item.confirmed++;
        else if (d.status === "dismissed") item.dismissed++;
        else if (d.status === "unresolved") item.unresolved++;
        groups.set(key,item);
    }
    return [...groups.values()].sort((a,b) =>
        (b.confirmed+b.dismissed) - (a.confirmed+a.dismissed)).slice(0,20);
}
