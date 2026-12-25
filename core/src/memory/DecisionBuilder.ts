import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { ConfirmedAnswer } from "../models/ConfirmedAnswer.js";
import type { Decision } from "../models/Decision.js";
import { describeCondition } from "./MonitoringCondition.js";
import type { AnalysisResult } from "../models/Analysis.js";
import { validDataKey, dataFacts } from "../semantic/BusinessFacts.js";
import { captureSemanticBaseline } from "../semantic/SemanticEvidence.js";

/** The chosen answer describes something the current code does not do. */
export const notInCodeYet = (impact?: string) => impact?.startsWith("The current code does something else") === true;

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
        const example = detection.evidence?.example as { inputs?: unknown; result?: unknown } | undefined;
        if (typeof example?.inputs === "string" && typeof example.result === "string") {
            evidence.push(`Evidence: Example when decided: with ${example.inputs} the method ${example.result}` +
                (selected.intentConfirmed && selected.expected ? `; agreed outcome: ${selected.expected}` : ""));
        }
        if (selected.intentConfirmed && notInCodeYet(selected.currentCodeImpact)) evidence.push("Evidence: Not in the code yet when it was decided");
        const discovered = result.discoveryOrigin === "ai-discovered";
        const fingerprint = discovered && typeof detection.evidence?.methodFingerprint === "string"
            ? detection.evidence.methodFingerprint
            : "sha256:" + createHash("sha256").update(JSON.stringify(detection.evidence ?? null)).digest("hex");

        const dataKeys = selected.intentConfirmed && !selected.condition && Array.isArray(detection.evidence.dataKeys)
            ? [...new Set(detection.evidence.dataKeys.filter((key): key is string=>typeof key==="string" && validDataKey(key)))] : [];
        const baseline = selected.intentConfirmed && !selected.condition && analysis
            ? captureSemanticBaseline(analysis,detection.filePath,detection.symbol) ?? null : null;
        const method = analysis?.sourceFacts?.methods.find(m=>m.symbol===detection.symbol);
        if (baseline && method && dataKeys.length) {
            baseline.facts=[...new Set([...dataKeys.flatMap(key=>dataFacts(method,key)),...baseline.facts])];
        }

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
            ...(dataKeys.length ? {dataKeys} : {}),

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