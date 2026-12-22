import path from "node:path";
import { createHash } from "node:crypto";
import type { AnalyzerOutput } from "../models/Analysis.js";
import { methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import { methodVersions, semanticDecisionKey, semanticFacts, referenceSemanticFacts, dataSemanticFacts, type SemanticEvidence, type SemanticReviewPlan, type SemanticReviewJob } from "../semantic/SemanticEvidence.js";
import { compareFacts } from "../semantic/DeltaFacts.js";
import { BUSINESS_COMPLETE } from "../semantic/BusinessFacts.js";
import { comparableWith, constantChanges, constantFact, VALUES_SHOWN } from "../semantic/ShownValues.js";
import { CONSTANT_PREFIX, DependencyIndex, eligibleDecision, type MethodEntry } from "./DependencyIndex.js";
import { INVESTIGATED_PREFIX, isInvestigatedDependency } from "../discovery/Provenance.js";
import type { Decision, DecisionDependency } from "../models/Decision.js";

const hash = (value: unknown) => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");

type Resolved = MethodEntry & { relationship: string; contextFiles: string[] };

/**
 * A method the discovery investigation relied on (an upstream caller, say) is not reachable
 * through the downstream call walk, so resolve it directly. A caller that no longer resolves
 * to a direct call is still reviewed: the guard may have moved rather than disappeared.
 */
function resolveInvestigated(index: DependencyIndex, anchor: MethodEntry, baseline: DecisionDependency): Resolved | undefined {
    const entry = index.method(baseline.file, baseline.symbol);
    if (!entry) return undefined;
    const kind = baseline.relationship.slice(INVESTIGATED_PREFIX.length);
    const same = (e: MethodEntry) => e.file === entry.file && e.method.symbol === entry.method.symbol;
    // The hop is measured against the method it was found through, which is the anchor for a direct find.
    const via = baseline.via ? index.method(baseline.via.file, baseline.via.symbol) : undefined;
    const hop = via ?? anchor;
    const unresolved = " (no longer resolves to a direct call)";
    let relationship: string;
    if (kind === "caller") {
        relationship = entry.method.symbol + " -> " + hop.method.symbol +
            (hop === anchor ? "" : " -> " + anchor.method.symbol) +
            (index.callers(hop.file, hop.method.symbol).some(same) ? "" : unresolved);
    } else if (kind === "callee") {
        relationship = anchor.method.symbol + (hop === anchor ? "" : " -> " + hop.method.symbol) + " -> " + entry.method.symbol +
            (index.callees(hop.file, hop.method.symbol).some(same) ? "" : unresolved);
    } else if (kind.startsWith("data:")) {
        const key = kind.slice("data:".length);
        relationship = "Candidate shared declared-type property "+key+"; runtime data identity unverified";
    } else if (kind.startsWith("reference:")) {
        const name = kind.slice("reference:".length);
        // No direct call chain is asserted for name-only matches. The candidate
        // remains reviewable even after the original occurrence disappears.
        const stillPresent = entry.method.calls.some(call => call.split(".").pop() === name);
        relationship = "Investigated exact call-name candidate (" + name + "): " + entry.method.symbol +
            " related to " + hop.method.symbol + (stillPresent ? "; runtime target unverified" : "; original name no longer observed");
    } else {
        relationship = "Investigated related method: " + entry.method.symbol;
    }
    return {...entry, relationship, contextFiles: [...new Set([anchor.file, ...(via ? [via.file] : []), entry.file])]};
}

/**
 * "Should the method ..." is a decision about the method it was asked on. Another method that only
 * reads the same property cannot change what that method does. Rules worded for the whole
 * application, writers, the property's own class and anything on a call path are still reviewed.
 */
function outsideScope(decision: Decision, index: DependencyIndex, anchor: MethodEntry, target: MethodEntry,
    baseline: DecisionDependency | undefined, current: string[]): string | undefined {
    const text = decision.requirement ?? decision.reason, name = anchor.method.methodName;
    const keys = decision.dataKeys ?? [];
    const mentions = (word: string) => new RegExp("(^|[^\\w$])" + word.replace(/\$/g,"\\$&") + "(?![\\w$])").test(text);
    if (!keys.length || !(/\b(?:the|this) method\b/i.test(text) || mentions(name))) return undefined;
    if (/\b(all|any|every|each|never|always|everywhere|anywhere|across|no)\b/i.test(text) || mentions(target.method.methodName)) return undefined;
    if (baseline && !baseline.relationship.startsWith(INVESTIGATED_PREFIX + "data:")) return undefined;
    // Both versions must be fully extracted and must not write the property.
    const readsOnly = (facts: string[]) => facts.includes(BUSINESS_COMPLETE) && keys.every(key =>
        !facts.some(fact => fact.startsWith(`Data access counts: ${key} reads=`) && !fact.endsWith(" writes=0")));
    if (!readsOnly(current) || (baseline && !readsOnly(baseline.facts))) return undefined;
    if (keys.some(key => key.split("#")[0] === target.method.className)) return undefined;
    const reaches = (from: MethodEntry, to: MethodEntry) => index.targets(from.file,from.method.symbol)
        .some(t => t.file === to.file && t.method.symbol === to.method.symbol);
    if (target.file === anchor.file || reaches(anchor,target) || reaches(target,anchor)) return undefined;
    return `The requirement is about ${anchor.method.symbol}, which this change does not touch; ${target.method.symbol} only reads the same property.`;
}

/** A constant in another file has no method of its own: the decision's method is reviewed with the old and the new value. */
function reviewConstant(plan: SemanticReviewPlan, index: DependencyIndex, d: Decision, anchor: MethodEntry | undefined, recorded: DecisionDependency, relative: string): void {
    const name = recorded.relationship.slice(CONSTANT_PREFIX.length), key = hash([path.resolve(index.root),d.id,relative,recorded.symbol]);
    const found = index.constant(recorded.symbol);
    const line = found && found.file === relative ? constantFact(name,found.value) : undefined;
    const changes = constantChanges(recorded.facts,[...(line ? [line] : []),VALUES_SHOWN],true);
    const snapshotKey = hash([semanticDecisionKey(d),relative,recorded.symbol,anchor ? methodFingerprint(anchor.method) : null,...changes]);
    // A method that no longer uses the constant is reviewed when its own file is saved.
    if (!changes.length || !anchor?.method.constants?.some(use => use.key === recorded.symbol)) {
        plan.unchanged.push({key,snapshotKey});
        return;
    }
    const before = d.semanticBaseline?.facts, method = comparableWith(before,anchor.method);
    const current = [...semanticFacts(method),...(line ? [line] : [])];
    const versions = methodVersions(before ? {...d.semanticBaseline!,facts:[...before,recorded.facts[0]]} : undefined,method,current);
    plan.jobs.push({decision:d,key,snapshotKey,constant:recorded.symbol,hasVisibleChange:true,versions,
        baselineKind:"recorded-method-facts",
        evidence:[...current.map((text,i) => ({id:"C"+(i+1),kind:"current" as const,text})),
            ...changes.map((text,i) => ({id:"D"+(i+1),kind:"delta" as const,text}))],
        relatedContext:{changedFile:relative,changedSymbol:recorded.symbol,anchorFile:anchor.file,
            relationship:`${anchor.method.symbol} uses the constant ${name}, declared in ${relative}`},
        contextFiles:[anchor.file,relative]});
}

/** Only compare methods in the changed file that the candidate graph links to a decision. */
export function planDependencyReviews(output: AnalyzerOutput, index: DependencyIndex, file: string): SemanticReviewPlan {
    const plan: SemanticReviewPlan = {jobs:[],unchanged:[],unavailable:[]};
    const relative = index.relative(file);
    const source = output.analysis.sourceFacts;
    if (!relative || !source || index.relative(source.filePath) !== relative) return plan;
    index.rebuildDecisions(output.memory.decisions);
    const affected = index.affected(file);
    for (const d of output.memory.decisions) {
        if (!affected.has(d.id) || !eligibleDecision(d)) continue;
        // The anchor's own file is reviewed directly, unless investigated evidence also lives there.
        if (index.relative(d.source.file) === relative &&
            !(d.dependencies ?? []).some(t => isInvestigatedDependency(t) && index.relative(t.file) === relative) && !(d.dataKeys ?? []).length) continue;
        const anchor = index.method(d.source.file,d.source.symbol);
        for (const recorded of (d.dependencies ?? []).filter(t => t.relationship.startsWith(CONSTANT_PREFIX) && index.relative(t.file) === relative)) {
            reviewConstant(plan,index,d,anchor,recorded,relative);
        }
        const currentTargets = [...index.dataTargets(d), ...index.targets(d.source.file,d.source.symbol)].filter(t => t.file === relative);
        const baselines = (d.dependencies ?? []).filter(t => index.relative(t.file) === relative && !t.relationship.startsWith(CONSTANT_PREFIX));
        const symbols = new Set([...currentTargets.map(t => t.method.symbol),...baselines.map(t => t.symbol)]);
        for (const symbol of symbols) {
            const key = hash([path.resolve(index.root),d.id,relative,symbol]);
            const baseline = baselines.find(t => t.symbol === symbol);
            const target = (anchor && baseline && (baseline.relationship.startsWith(INVESTIGATED_PREFIX + "reference:") || baseline.relationship.startsWith(INVESTIGATED_PREFIX + "data:"))
                ? resolveInvestigated(index,anchor,baseline) : undefined) ??
                currentTargets.find(t => t.method.symbol === symbol) ??
                (anchor && baseline && isInvestigatedDependency(baseline) ? resolveInvestigated(index,anchor,baseline) : undefined);
            const historical = semanticDecisionKey(d);
            const unavailable = (reason: string) => plan.unavailable.push({
                decision:d,key,snapshotKey:hash([historical,relative,symbol,reason]),reason
            });
            if (!anchor || !target) {
                // An original relationship may have disappeared. Never assume the old call is still active.
                unavailable("Previously linked method or candidate call relationship cannot be identified.");
                continue;
            }
            // A query without a recorded version has nothing to be compared with.
            if (!baseline && target.method.hasBody !== true) continue;
            const fingerprint = methodFingerprint(target.method);
            const method = comparableWith(baseline?.facts,target.method);
            const constants = constantChanges(baseline?.facts,semanticFacts(method),baseline?.methodFingerprint === fingerprint);
            const snapshotKey = hash([historical,fingerprint,methodFingerprint(anchor.method),target.relationship,...constants]);
            if (baseline?.methodFingerprint === fingerprint && !constants.length) {
                plan.unchanged.push({key,snapshotKey});
                continue;
            }
            const referencePrefix = INVESTIGATED_PREFIX + "reference:";
            const referenceName = baseline?.relationship.startsWith(referencePrefix)
                ? baseline.relationship.slice(referencePrefix.length) : undefined;
            const dataPrefix = INVESTIGATED_PREFIX + "data:";
            const dataKey = (baseline?.relationship ?? target.relationship).startsWith(dataPrefix)
                ? (baseline?.relationship ?? target.relationship).slice(dataPrefix.length) : undefined;
            const current = dataKey ? [...new Set([...new Set([dataKey,...(d.dataKeys ?? [])])].flatMap(key=>dataSemanticFacts(method,key)))] :
                referenceName ? referenceSemanticFacts(method,referenceName) : semanticFacts(method);
            const evidence: SemanticEvidence[] = current.map((text,i) => ({
                id:"C"+(i+1),kind:"current",text:relative+" · "+symbol+" · "+text
            }));
            evidence.push({id:"K0",kind:"context",text:(dataKey ? "Candidate shared data property (not proven alias/storage): "+dataKey+" · " : baseline?.relationship.startsWith(INVESTIGATED_PREFIX + "reference:") ? "Candidate lexical relationship (not a resolved call chain): " : "Candidate declared-type call chain: ")+target.relationship});
            evidence.push(...semanticFacts(anchor.method).slice(0,16).map((text,i) => ({
                id:"K"+(i+1),kind:"context" as const,text:anchor.file+" · "+anchor.method.symbol+" · "+text
            })));
            const outside = outsideScope(d,index,anchor,target,baseline,current);
            let hasVisibleChange = true;
            let logic: SemanticReviewJob["logic"];
            if (baseline) {
                const changes = compareFacts(baseline.facts,current,d.requirement ?? d.reason,constants);
                evidence.push(...changes.added.slice(0,18).map((text,i) => ({id:"A"+(i+1),kind:"added" as const,text})));
                evidence.push(...changes.removed.slice(0,18).map((text,i) => ({id:"R"+(i+1),kind:"removed" as const,text})));
                evidence.push(...changes.delta);
                hasVisibleChange = changes.hasVisibleChange;
                logic = changes.logic;
            }
            plan.jobs.push({decision:d,key,snapshotKey,evidence,hasVisibleChange,...(outside ? {outsideScope:outside} : {}),versions:methodVersions(baseline,method,current),...(logic ? {logic} : {}),
                baselineKind:baseline ? "recorded-method-facts" : "legacy-citations-only",
                relatedContext:{changedFile:relative,changedSymbol:symbol,anchorFile:anchor.file,
                    relationship:dataKey ? "Candidate shared data property "+dataKey+" (runtime identity unverified)" : target.relationship},
                contextFiles:target.contextFiles
            });
        }
    }
    return plan;
}
