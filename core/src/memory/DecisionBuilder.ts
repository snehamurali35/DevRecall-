import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { ConfirmedAnswer } from "../models/ConfirmedAnswer.js";
import type { Decision, DecisionContract, DecisionScope, DiscoveryContext } from "../models/Decision.js";
import { describeCondition } from "./MonitoringCondition.js";
import type { AnalysisResult, MethodFacts } from "../models/Analysis.js";
import { validDataKey, dataFacts } from "../semantic/BusinessFacts.js";
import type { RawAnswer } from "../ai/RawResponseSchema.js";
import { meetsExpectation } from "../discovery/SpecificQuestions.js";
import { happens, methodText, scopeOf } from "../semantic/DecisionScope.js";
import { captureSemanticBaseline } from "../semantic/SemanticEvidence.js";

/** The chosen answer describes something the current code does not do: a run showed it, or the model read it that way. */
export const notInCodeYet = ({ contract }: Pick<Decision, "contract">) => contract?.baseline.assessment === "violated" ||
    contract?.baseline.assessment === "unknown" && contract.discovery.alternatives.some(answer => answer.selected && answer.modelSaysImplemented === false);

const fileText = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return undefined; } };

interface Process { concern: string; code?: string; earlier?: string; fits?: Record<string, boolean>; investigation: DecisionContract["discovery"]["investigation"]; behavior: DecisionContract["discovery"]["behavior"] }

/** "Only if food > 0", and the one statement it is about stands behind exactly that condition: that can be read from the code, no run is needed. */
function standsBehind({ resolved, subjects, others }: DecisionScope, rule: string): boolean {
    const asked = /^\S+ must call [\w$.]+(?:\([^]*?\))? only if ([^]+?)\.?$/.exec(rule)?.[1]?.split(/ && | and /).map(part => part.replace(/\s+/g, "")), when = subjects[0]?.when.map(part => part.replace(/\s+/g, "")) ?? [];
    return resolved && subjects.length === 1 && asked !== undefined && asked.every(part => when.includes(part)) && !others.includes(subjects[0]!.action);
}

/** Everything known when the answer was picked: how the question came about, what was offered, which code it governs, and whether the code followed it then. */
function contractOf({ detection, question }: GeneratedQuestion, selected: ConfirmedAnswer, method: MethodFacts, file: string, source?: string | null): DecisionContract | undefined {
    const process = detection.evidence?.process as Process | undefined, offered = question.options as RawAnswer[];
    if (!process || !selected.requirement) return undefined;
    // The analyzer hides secrets in the code it returns, so that is what is saved. Only the lines are looked up in the file itself.
    const written = methodText(source, method), placed = methodText(fileText(detection.filePath), method), scope = scopeOf(method, selected.requirement, process.code, placed);
    const picked = offered.find(option => option.label === selected.label), version = selected.version ?? picked?.version, example = detection.evidence.example as { inputs: string; result: string } | undefined;
    const met = version ? version === "current" : example && selected.expected ? meetsExpectation(example.result, selected.expected) : undefined;
    const rule = selected.requirement.replace(/\.? *Reason: .*$/s, ""), read = met === undefined && standsBehind(scope, rule);
    const rationale = /Reason: (.*)$/s.exec(selected.requirement)?.[1];
    const looked = selected.check, fits = process.fits?.[selected.label], now = example ? ` With ${example.inputs} the method ${example.result}.` : "";
    return { version: 1, decidedAt: new Date().toISOString(),
        intent: { label: selected.label, rule, ...(rationale ? { rationale } : {}) },
        discovery: { concern: process.concern, question: question.question, explanation: question.explanation, investigation: process.investigation,
            evidence: (Array.isArray(detection.evidence.citedFacts) ? detection.evidence.citedFacts as { text: string; origin?: { file: string; symbol: string; relationship: string } }[] : (detection.evidence.citations as string[] | undefined ?? []).map(text => ({ text, origin: undefined })))
                .map(({ text, origin }) => ({ text, ...(origin ? { file: origin.file, symbol: origin.symbol, relationship: origin.relationship } : {}) })),
            behavior: process.behavior.map(row => { const seen = happens(scope, row.result); return { ...row, ...(seen !== undefined ? { happens: seen } : {}) }; }),
            alternatives: (offered.some(option => option.label === selected.label) ? offered : [...offered, selected]).map(option => ({ label: option.label, requirement: option.requirement ?? option.reason, consequence: option.consequence, selected: option.label === selected.label,
                ...("outcome" in option && option.outcome ? { outcome: option.outcome } : {}), ...(option.expected ? { expected: option.expected } : {}), ...(option.version ? { implementation: option.version } : {}), ...(process.fits?.[option.label] !== undefined ? { modelSaysImplemented: process.fits[option.label] } : {}) })),
            ...(selected.replaces ? { replaces: selected.replaces } : {}), ...(detection.evidence.change ? { change: detection.evidence.change as DecisionContract["discovery"]["change"] } : {}) },
        scope,
        baseline: looked ? { assessment: looked.today === "holds" ? "satisfied" : looked.today === "unclear" ? "unknown" : "violated", why: `What DevRecall searched for: ${looked.looksFor}. It found that ${looked.why}.` } : { assessment: read ? "satisfied" : met === undefined ? "unknown" : met ? "satisfied" : "violated",
            why: read ? "The statement stood behind exactly this condition." : met === undefined ? "No run of the code shows it." + (fits === undefined ? "" : ` The model read the code as ${fits ? "doing" : "not doing"} this.`) : (met ? "The code did this when it was decided." : "The code did something else when it was decided.") + now },
        implementation: { ...(process.code ? { detail: process.code } : {}), ...(written ? { method: written.text } : {}), ...(placed ? { location: { file, symbol: method.symbol, startLine: placed.startLine, endLine: placed.endLine } } : {}), ...(process.earlier ? { earlier: process.earlier } : {}) } };
}

export class DecisionBuilder {

    build(
        result: GeneratedQuestion,
        selected: ConfirmedAnswer,
        projectRoot: string,
        analysis?: AnalysisResult
    ): Decision {

        const { detection, question } = result;

        const relativeFile = path.relative(
            projectRoot,
            detection.filePath
        );

        if (
            relativeFile === ".." ||
            relativeFile.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relativeFile)
        ) {
            throw new Error(
                "Decision source is outside the project."
            );
        }

        const evidence = [`Source: ${detection.symbol}`, `Pattern: ${detection.patternId}`];
        const calls = detection.evidence?.candidatePersistenceCalls;
        if (Array.isArray(calls)) {
            for (const call of calls) {
                if (typeof call === "string") evidence.push(`Possible persistence call: ${call}`);
            }
        }
        const mutations = detection.evidence?.mutations;
        if (Array.isArray(mutations)) evidence.push(`Observed mutation expressions: ${mutations.length}`);

        const citations = detection.evidence?.citations;
        if (Array.isArray(citations)) {
            for (const citation of citations) {
                if (typeof citation === "string") evidence.push(`Evidence: ${citation}`);
            }
        }
        // Preserve prompt-local citation IDs and exact source identity for investigated facts.
        // The ordinary text citations above remain backward compatible.
        const citedFacts = detection.evidence?.citedFacts;
        if (Array.isArray(citedFacts)) {
            for (const fact of citedFacts) {
                if (typeof fact?.id === "string" && /^M\d+\.T\d+$/.test(fact.id) &&
                    typeof fact.text === "string" && typeof fact.origin?.file === "string" &&
                    typeof fact.origin?.symbol === "string") {
                    evidence.push("Evidence: [" + fact.id + "] " + fact.origin.file + " · " +
                        fact.origin.symbol + " · " + fact.text);
                }
            }
        }
        // Kept as evidence, not in the requirement: the exact result also depends on parts of the method this decision is not about.
        const example = detection.evidence?.example as { inputs?: unknown; result?: unknown; before?: unknown } | undefined;
        if (typeof example?.inputs === "string" && typeof example.result === "string") {
            evidence.push(`Evidence: Example when decided: with ${example.inputs} the method ${example.result}` +
                (selected.intentConfirmed && selected.expected ? `; agreed outcome: ${selected.expected}` : ""));
        }
        const method = analysis?.sourceFacts?.methods.find(m=>m.symbol===detection.symbol);
        const contract = selected.intentConfirmed && !selected.condition && method ? contractOf(result,selected,method,relativeFile.split(path.sep).join("/"),analysis?.sourceFacts?.code) : undefined;
        if (notInCodeYet({contract})) evidence.push("Evidence: Not in the code yet when it was decided");
        const discovered = result.discoveryOrigin === "ai-discovered";
        const fingerprint = discovered && typeof detection.evidence?.methodFingerprint === "string"
            ? detection.evidence.methodFingerprint
            : "sha256:" + createHash("sha256").update(JSON.stringify(detection.evidence ?? null)).digest("hex");

        const dataKeys = selected.intentConfirmed && !selected.condition && Array.isArray(detection.evidence.dataKeys)
            ? [...new Set(detection.evidence.dataKeys.filter((key): key is string=>typeof key==="string" && validDataKey(key)))] : [];
        const baseline = selected.intentConfirmed && !selected.condition && analysis
            ? captureSemanticBaseline(analysis,detection.filePath,detection.symbol) ?? null : null;
        if (baseline && method && dataKeys.length) {
            baseline.facts=[...new Set([...dataKeys.flatMap(key=>dataFacts(method,key)),...baseline.facts])];
        }

        // Capture the displayed proposal even when there is no deterministic condition.
        // A developer's chosen intent is separate from the AI's assessment of current code.
        const storedCitations: DiscoveryContext["citations"] = [];
        for (const fact of Array.isArray(citedFacts) ? citedFacts : []) {
            if (typeof fact?.id !== "string" || typeof fact.text !== "string") continue;
            const origin = fact.origin;
            storedCitations.push({id: fact.id, text: fact.text,
                ...(typeof origin?.file === "string" && typeof origin.symbol === "string" ? {origin: {
                    file: origin.file, symbol: origin.symbol,
                    ...(typeof origin.relationship === "string" ? {relationship: origin.relationship} : {}),
                    ...(typeof origin.dataKey === "string" ? {dataKey: origin.dataKey} : {})
                }} : {})});
        }
        const discoveryContext: DiscoveryContext = {
            question: question.question, explanation: question.explanation ?? "", lineNumber: detection.lineNumber ?? 0,
            alternatives: (question.options ?? []).map(option => ({
                label: option.label, reason: option.reason, requirement: option.requirement,
                consequence: option.consequence, currentCodeImpact: option.currentCodeImpact,
                proposedCondition: option.proposedCondition, expected: option.expected
            })),
            selected: {label: selected.label ?? selected.reason, reason: selected.reason, requirement: selected.requirement,
                expected: selected.expected, consequence: selected.consequence, currentCodeImpact: selected.currentCodeImpact ?? "",
                condition: selected.condition, intentConfirmed: selected.intentConfirmed},
            citations: storedCitations,
            ...(typeof example?.inputs === "string" && typeof example.result === "string" ? {example: {
                inputs: example.inputs, result: example.result,
                ...(typeof example.before === "string" ? {before: example.before} : {}),
                ...(selected.intentConfirmed && selected.expected ? {expected: selected.expected} : {})
            }} : {})
        };
        return {
            id: `DEC-${randomUUID()}`,

            category: detection.category,
            considerationId: question.considerationId,

            title: question.question,

            reason: selected.reason,
            requirement: selected.intentConfirmed
                ? selected.requirement ?? `${question.question} — ${selected.reason}`
                : null,
            // Describe only the monitoring assumption explicitly confirmed by the user.
            assumption: selected.condition ? describeCondition(selected.condition) : null,
            discoveryOrigin: result.discoveryOrigin ?? "catalog",
            evidence,
            semanticBaseline: baseline,
            discoveryContext,
            ...(dataKeys.length ? {dataKeys} : {}),
            ...(contract ? {contract} : {}),
            ...(selected.intentConfirmed && selected.check ? {check: { checks: selected.check.checks, evidence: selected.check.evidence, held: selected.check.held, files: selected.check.files }} : {}),

            source: {
                file: relativeFile.split(path.sep).join("/"),
                symbol: detection.symbol,
                fingerprint,
                patternId: detection.patternId
            },

            condition: selected.condition,

            consequence: selected.consequence,

            status: selected.dismissed ? "dismissed" : selected.intentConfirmed ? "accepted" : "unresolved"
        };
    }
}