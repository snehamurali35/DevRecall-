import path from "node:path";
import { createHash } from "node:crypto";
import { DISCOVERY_PATTERN, methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import type { AnalyzerOutput, MethodFacts, AnalysisResult } from "../models/Analysis.js";
import type { Decision, SemanticBaseline } from "../models/Decision.js";
import { controlContextFacts } from "./ControlContext.js";
import { BUSINESS_COMPLETE, businessFacts, dataFacts } from "./BusinessFacts.js";
import { VALUES_HIDDEN, VALUES_SHOWN, comparableWith, constantChanges, constantFact, shorten, showsValues } from "./ShownValues.js";
import { changeSubject, changedWords, compareFacts, intentOperations, mentionsOperation, concern, concerning, silentOn, checkRule, checkRuleOfCaller, type ClaimCheck, untouched, silentAbout } from "./DeltaFacts.js";
import { logicFacts, storedShape, type LogicDelta } from "./LogicModel.js";

export type SemanticEvidence = { id: string; kind: "current" | "added" | "removed" | "original-citation" | "context" | "delta" | "probe" | "analysis"; text: string };

export interface MethodVersion { facts: string[]; calls?: string[]; shape?: string[] | null }

export interface SemanticReviewJob {
    decision: Decision;
    key: string;
    snapshotKey: string;
    baselineKind: "recorded-method-facts" | "legacy-citations-only";
    evidence: SemanticEvidence[];
    hasVisibleChange: boolean;
    /** Before/after conditions, when both versions were completely modelled. */
    logic?: LogicDelta;
    /** Both versions as the analyzer described them, for follow-up analyses. */
    versions?: { before?: MethodVersion; after: MethodVersion };
    relatedContext?: { changedFile: string; changedSymbol: string; anchorFile: string; relationship: string };
    contextFiles?: string[];
    /** Key of a constant in another file whose value changed. The reviewed method is then the decision's own. */
    constant?: string;
    /** Why this linked change cannot affect a requirement that is only about another method. */
    outsideScope?: string;
    /** Other methods that use the changed property, whose own decisions say nothing about it. */
    alsoAffects?: string[];
}

/** The method under review: the changed one, or the one that uses a changed constant. */
export const reviewedMethod = (job: SemanticReviewJob) => job.relatedContext && !job.constant
    ? { file: job.relatedContext.changedFile, symbol: job.relatedContext.changedSymbol } : { file: job.decision.source.file, symbol: job.decision.source.symbol };

export interface SemanticReviewPlan {
    jobs: SemanticReviewJob[];
    unchanged: { key: string; snapshotKey: string }[];
    unavailable: { decision: Decision; key: string; snapshotKey: string; reason: string }[];
}

function hash(value: unknown): string {
    return "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Bounded lexical facts, with values when the analyzer supplied them. Order is syntactic, not a runtime trace. */
export function semanticFacts(method: MethodFacts): string[] {
    const calls = method.calls.slice(0, 40);
    const counts = new Map<string, number>();
    for (const call of method.calls) counts.set(call, (counts.get(call) ?? 0) + 1);
    return [
        ...businessFacts(method),
        ...method.annotations.slice(0, 5).map(value => "Explicit annotation: " + value),
        ...method.unresolvedAnnotations.slice(0, 3).map(value => "Unresolved annotation: " + value),
        ...(method.annotationValues ?? []).map(value => "Annotation value: " + value),
        ...(method.constants ?? []).flatMap(use => use.value === null ? [] : [constantFact(use.name, use.value)]),
        ...calls.map((call, i) => "Lexical call " + (i + 1) + ": " + call),
        ...[...counts].slice(0, 12).map(([call,count]) => "Call occurrences: " + call + " = " + count),
        "Total observed call occurrences: " + method.calls.length,
        ...controlContextFacts(method.semanticShape, method.semanticShapeComplete, method.calls),
        ...logicFacts(method.semanticShape, method.semanticShapeComplete),
        ...(method.statementKinds ?? []).slice(0, 12).map((kind, i) => "Statement " + (i + 1) + ": " + kind),
        ...(method.modifiers ?? []).slice(0, 5).map(value => "Modifier: " + value),
        ...((method.semanticShape ?? []).slice(0, 42).map((value, i) => "Syntax " + (i + 1) + ": " + value)),
        showsValues(method) ? VALUES_SHOWN : VALUES_HIDDEN
    ].map(value => showsValues(method) ? shorten(value, 260) : value.slice(0, 260));
}

/**
 * The analyzer's calls list is not subject to the bounded syntax tree limit.
 * Retain an exact-name count even when that occurrence was beyond the general
 * semanticFacts() call budget. This is lexical cardinality, not execution.
 */
export function referenceSemanticFacts(method: MethodFacts, name: string): string[] {
    const matches = method.calls.filter(call => call.split(".").pop() === name);
    const counts = new Map<string, number>();
    for (const call of matches) counts.set(call,(counts.get(call) ?? 0) + 1);
    return [...new Set([
        "Function reference occurrences: " + name + " = " + matches.length,
        ...[...counts].slice(0,8).map(([call,count]) => "Call occurrences: " + call + " = " + count),
        ...semanticFacts(method)
    ])];
}

export function dataSemanticFacts(method: MethodFacts, key: string): string[] {
    return [...new Set([...dataFacts(method,key), ...semanticFacts(method)])];
}

export function captureSemanticBaseline(analysis: AnalysisResult, file: string, symbol: string): SemanticBaseline | undefined {
    const facts = analysis.sourceFacts;
    if (!facts || path.resolve(facts.filePath) !== path.resolve(file)) return undefined;
    const methods = facts.methods.filter(method => method.symbol === symbol && method.hasBody === true);
    if (methods.length !== 1) return undefined;
    return { methodFingerprint: methodFingerprint(methods[0]), facts: semanticFacts(methods[0]), ...wholeShape(methods[0]) };
}

export const wholeShape = (method: MethodFacts) =>
    method.semanticShapeComplete && method.semanticShape?.length ? { semanticShape: method.semanticShape } : {};

export function methodVersions(baseline: SemanticBaseline | null | undefined, method: MethodFacts, current: string[]) {
    return {
        ...(Array.isArray(baseline?.facts) ? { before: { facts: baseline.facts, shape: baseline.semanticShape ?? storedShape(baseline.facts) } } : {}),
        after: { facts: current, calls: method.calls, shape: wholeShape(method).semanticShape }
    };
}

export function semanticDecisionKey(decision: Decision): string {
    // Include the actual confirmed intent; a revised decision must invalidate cache.
    return hash([decision.id, decision.status, decision.condition, decision.requirement,
        decision.reason, decision.source, decision.semanticBaseline ?? null, decision.evidence ?? [], decision.dependencies ?? [], decision.dataKeys ?? [], decision.discoveryContext ?? null]);
}

export function planSemanticReviews(output: AnalyzerOutput, root: string, sourceFile: string): SemanticReviewPlan {
    const plan: SemanticReviewPlan = { jobs: [], unchanged: [], unavailable: [] };
    const facts = output.analysis.sourceFacts;
    const file = path.resolve(sourceFile);
    const relative = path.relative(root, file);
    if (!facts || path.resolve(facts.filePath) !== file || relative === ".." ||
        relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return plan;

    for (const d of output.memory.decisions) {
        // Never silently treat an unsupported deterministic condition as an AI check.
        if (d.status !== "accepted" || d.condition !== null ||
            !(d.source.patternId === DISCOVERY_PATTERN || d.semanticBaseline) ||
            path.resolve(root, d.source.file) !== file || !d.reason?.trim()) continue;
        const decisionKey = semanticDecisionKey(d);
        const key = hash([path.resolve(root),d.id]);
        const methods = facts.methods.filter(m => m.symbol === d.source.symbol && m.hasBody === true);
        if (methods.length !== 1) {
            plan.unavailable.push({ decision:d, key, snapshotKey:hash([decisionKey,"missing-method"]),
                reason:"The original method cannot be uniquely identified in the saved file." });
            continue;
        }
        const fingerprint = methodFingerprint(methods[0]);
        const baseline = d.semanticBaseline?.facts;
        const method = comparableWith(baseline,methods[0]);
        const current = [...new Set([...(d.dataKeys ?? []).flatMap(key => dataFacts(method,key)), ...semanticFacts(method)])];
        const historicalFingerprint = d.semanticBaseline?.methodFingerprint ?? d.source.fingerprint;
        const constants = constantChanges(baseline,current,historicalFingerprint === fingerprint);
        const snapshotKey = hash([decisionKey,fingerprint,...constants]);
        if (historicalFingerprint === fingerprint && !constants.length) {
            plan.unchanged.push({key,snapshotKey});
            continue; // No implementation change relative to the recorded intent.
        }

        const evidence: SemanticEvidence[] = current.map((text,i) => ({id:"C"+(i+1),kind:"current",text}));
        let hasVisibleChange = true;
        let logic: LogicDelta | undefined;
        if (Array.isArray(baseline)) {
            const changes = compareFacts(baseline,current,d.requirement ?? d.reason,constants);
            evidence.push(...changes.added.slice(0,18).map((text,i) => ({id:"A"+(i+1),kind:"added" as const,text})));
            evidence.push(...changes.removed.slice(0,18).map((text,i) => ({id:"R"+(i+1),kind:"removed" as const,text})));
            evidence.push(...changes.delta);
            hasVisibleChange = changes.hasVisibleChange;
            logic = changes.logic;
        } else {
            // An old discovery stored citations, not a complete before snapshot.
            // Do not manufacture a historical diff from a partial citation list.
            evidence.push(...(d.evidence ?? []).filter(text => text.startsWith("Evidence: "))
                .slice(0,10).map((text,i) => ({id:"B"+(i+1),kind:"original-citation" as const,text})));
        }

        plan.jobs.push({decision:d,key,snapshotKey,baselineKind:Array.isArray(baseline)
            ? "recorded-method-facts" : "legacy-citations-only", evidence,hasVisibleChange,
            versions:methodVersions(d.semanticBaseline,method,current),...(logic ? {logic} : {})});
    }
    return plan;
}

/**
 * The property that links the changed method to a decision about another method, when that decision says nothing about it. The other method
 * may behave differently now, but "send reminders only for tomorrow's list" is not broken because appointments are no longer marked as cancelled.
 */
export function linkedOnly(job: SemanticReviewJob): string | undefined {
    const key = /^Candidate shared data property (\S+)/.exec(job.relatedContext?.relationship ?? "")?.[1], before = job.versions?.before?.facts;
    if (!key || !before) return undefined;
    const changed = job.relatedContext!.changedSymbol.replace(/\(.*$/, "").split(/[.#]/).slice(-2);
    return silentAbout(job.decision, [key.split("#").pop()!, ...changed, ...changeSubject(before, job.versions!.after.facts).names]) ? key : undefined;
}

/** The changed method reads or writes the property differently now. */
export const accessChanged = (job: SemanticReviewJob, key: string) => job.evidence.some(fact => fact.kind === "delta" && fact.text.includes(`Data access changed: ${key} `));

/** Loop conditions of "do", what a loop goes through, "break", "continue" and "count++". The statements in the facts leave these out. */
function unsaid(shape: readonly string[]): string[] {
    const depth = (line: string) => line.length - line.trimStart().length, part = (at: number) => { let end = at + 1; while (end < shape.length && depth(shape[end]!) > depth(shape[at]!)) end++; return shape.slice(at, end).map(line => line.trim()).join(" "); };
    return shape.flatMap((line, i) => {
        const kind = line.trim();
        if (/^(?:BreakStmt|ContinueStmt)/.test(kind)) return [kind];
        if (/^UnaryExpr: (?:\+\+|--)/.test(kind)) return shape.slice(0, i).reverse().find(other => depth(other) < depth(line))?.trim() === "ForStmt" ? [] : [part(i)];
        if (kind !== "DoStmt" && kind !== "ForEachStmt") return [];
        const inner: string[] = [];
        for (let k = i + 1; k < shape.length && depth(shape[k]!) > depth(line); k++) if (depth(shape[k]!) === depth(line) + 2 && !/^\s*(?:BlockStmt|VariableDeclarationExpr)/.test(shape[k]!)) inner.push(part(k));
        return [kind + " " + inner.join(" ")];
    });
}

/** False when one of those is gone, or a new one can stop or skip what was there. */
function sameFlow(before: MethodVersion, after: MethodVersion): boolean {
    if (!before.shape || !after.shape) return !before.shape && !after.shape;
    const [old, now] = [unsaid(before.shape), unsaid(after.shape)];
    for (const item of old) { const at = now.indexOf(item); if (at < 0) return false; now.splice(at, 1); }
    return !now.some(item => /^(?:Break|Continue|Unary)/.test(item));
}

/** Whether the change can concern the decision at all, read from the code and not from what a model says. */
export function checkClaim(job: SemanticReviewJob, picked?: readonly string[]): ClaimCheck {
    const { before, after } = job.versions ?? {}, own = job.decision.semanticBaseline?.facts, { symbol } = reviewedMethod(job);
    if (!after || job.constant) return "unread";
    if (job.decision.source.symbol === symbol) {
        const state = before ? checkRule(job.decision, before.facts, after.facts, picked) : "unread";
        // Another annotation, modifier or parameter can change what an unchanged statement does.
        const declared = (facts: string[]) => facts.filter(fact => /^(?:Annotation|Modifier|Return type|Parameter|Throws)/.test(fact)).join("\n");
        return state === "kept" && (!sameFlow(before!, after) || declared(before!.facts) !== declared(after.facts)) ? "open" : state;
    }
    // What another class writes is what this one reads.
    const linked = /^Candidate shared data property (\S+)/.exec(job.relatedContext?.relationship ?? "")?.[1], lines = (facts: readonly string[]) => facts.filter(fact => fact.startsWith("Business: ")), [old, now] = [lines(before?.facts ?? []), lines(after.facts)];
    const different = [...old.filter(fact => !now.includes(fact)), ...now.filter(fact => !old.includes(fact))].join("\n");
    const data = [...new Set([...job.decision.dataKeys ?? [], ...(linked ? [linked] : [])])].filter(key => accessChanged(job, key) || new RegExp(`\\bset${key.split("#").pop()}\\(`, "i").test(different));
    if (data.length) return silentAbout(job.decision, data.map(key => key.split("#").pop()!)) ? "open" : "changed";
    if (!own) return "unread";
    return checkRuleOfCaller(job.decision, own, symbol.replace(/\(.*$/s, "").split("#").pop()!, before?.facts, after.facts, picked);
}

/**
 * Decisions the change does not concern, with the one it does concern. Only when that one is reviewed as well: a change is never passed over.
 * A decision whose own statement is as before stands with itself: there is nothing to review.
 * Reviewing the others costs minutes each, and a small model tends to blame them for a change that is about something else.
 */
export function outsideTheChange(jobs: SemanticReviewJob[]): Map<SemanticReviewJob, SemanticReviewJob> {
    const found = new Map<SemanticReviewJob, SemanticReviewJob>(), place = (job: SemanticReviewJob) => { const { file, symbol } = reviewedMethod(job); return file + "|" + symbol; };
    const read = jobs.flatMap(job => { const before = job.versions?.before?.facts; if (job.constant) return [];
        // A new method cannot break a rule about another one that neither calls it nor shares data with it.
        if (!before) { if (checkClaim(job) === "kept") found.set(job, job); return []; }
        const subject = changeSubject(before, job.versions!.after.facts);
        return [{ job, before, subject, kept: checkClaim(job) === "kept" }]; });
    for (const { job, before, subject, kept } of read) {
        const linked = linkedOnly(job), named = intentOperations(job.decision.requirement ?? job.decision.reason);
        // A decision about a caller that names nothing in the changed method, neither what changed nor any call it makes.
        const elsewhere = job.decision.source.symbol !== reviewedMethod(job).symbol && (named.length > 0 || [before, job.versions!.after.facts].every(facts => facts.includes(BUSINESS_COMPLETE))) &&
            !concern(job.decision, subject.names) && silentAbout(job.decision, [...subject.names, ...changedWords(before, job.versions!.after.facts)]) && ![...before, ...job.versions!.after.facts].some(fact => named.some(op => mentionsOperation(fact, op))) &&
            !(job.decision.dataKeys ?? []).some(key => accessChanged(job, key));
        if (!kept && !linked && !elsewhere && !untouched(job.decision, subject, before) && !(job.decision.source.symbol === reviewedMethod(job).symbol && silentOn(job.decision, subject))) continue;
        // A decision that only shares a property gives way to one that speaks of the change, whichever method that one is about.
        const about = read.filter(other => other.job !== job && !other.kept && place(other.job) === place(job) && (linked ? !silentAbout(other.job.decision, subject.names) : [...other.subject.names].sort().join() === [...subject.names].sort().join()))
            .map(other => ({ job: other.job, score: concern(other.job.decision, concerning(other.job.decision, other.subject)) || (silentOn(other.job.decision, other.subject) || untouched(other.job.decision, other.subject, other.before) ? 0 : 3) })).sort((a, b) => b.score - a.score)[0];
        if (kept) found.set(job, about?.score ? about.job : job);
        else if (about?.score && (about.score >= 5 || linked || !elsewhere || untouched(job.decision, subject, before))) found.set(job, about.job);
    }
    return found;
}
