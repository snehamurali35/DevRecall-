import path from "node:path";
import { createHash } from "node:crypto";
import type { AnalyzerOutput } from "../models/Analysis.js";
import { methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import { semanticDecisionKey, semanticFacts, type SemanticEvidence, type SemanticReviewPlan } from "../semantic/SemanticEvidence.js";
import { compareFacts } from "../semantic/DeltaFacts.js";
import { DependencyIndex, eligibleDecision } from "./DependencyIndex.js";

const hash = (value: unknown) => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Only compare methods in the changed file that the candidate graph links to a decision. */
export function planDependencyReviews(output: AnalyzerOutput, index: DependencyIndex, file: string): SemanticReviewPlan {
    const plan: SemanticReviewPlan = {jobs:[],unchanged:[],unavailable:[]};
    const relative = index.relative(file);
    const source = output.analysis.sourceFacts;
    if (!relative || !source || index.relative(source.filePath) !== relative) return plan;
    index.rebuildDecisions(output.memory.decisions);
    const affected = index.affected(file);
    for (const d of output.memory.decisions) {
        if (!affected.has(d.id) || !eligibleDecision(d) || index.relative(d.source.file) === relative) continue;
        const anchor = index.method(d.source.file,d.source.symbol);
        const currentTargets = index.targets(d.source.file,d.source.symbol).filter(t => t.file === relative);
        const baselines = (d.dependencies ?? []).filter(t => index.relative(t.file) === relative);
        const symbols = new Set([...currentTargets.map(t => t.method.symbol),...baselines.map(t => t.symbol)]);
        for (const symbol of symbols) {
            const key = hash([path.resolve(index.root),d.id,relative,symbol]);
            const target = currentTargets.find(t => t.method.symbol === symbol);
            const baseline = baselines.find(t => t.symbol === symbol);
            const historical = semanticDecisionKey(d);
            const unavailable = (reason: string) => plan.unavailable.push({
                decision:d,key,snapshotKey:hash([historical,relative,symbol,reason]),reason
            });
            if (!anchor || !target) {
                // An original relationship may have disappeared. Never assume the old call is still active.
                unavailable("Previously linked method or candidate call relationship cannot be identified.");
                continue;
            }
            const fingerprint = methodFingerprint(target.method);
            const snapshotKey = hash([historical,fingerprint,methodFingerprint(anchor.method),target.relationship]);
            if (baseline?.methodFingerprint === fingerprint) {
                plan.unchanged.push({key,snapshotKey});
                continue;
            }
            const current = semanticFacts(target.method);
            const evidence: SemanticEvidence[] = current.map((text,i) => ({
                id:"C"+(i+1),kind:"current",text:relative+" · "+symbol+" · "+text
            }));
            evidence.push({id:"K0",kind:"context",text:"Candidate declared-type call chain: "+target.relationship});
            evidence.push(...semanticFacts(anchor.method).slice(0,16).map((text,i) => ({
                id:"K"+(i+1),kind:"context" as const,text:anchor.file+" · "+anchor.method.symbol+" · "+text
            })));
            let hasVisibleChange = true;
            if (baseline) {
                const changes = compareFacts(baseline.facts,current,d.requirement ?? d.reason);
                evidence.push(...changes.added.slice(0,18).map((text,i) => ({id:"A"+(i+1),kind:"added" as const,text})));
                evidence.push(...changes.removed.slice(0,18).map((text,i) => ({id:"R"+(i+1),kind:"removed" as const,text})));
                evidence.push(...changes.delta);
                hasVisibleChange = changes.hasVisibleChange;
            }
            plan.jobs.push({decision:d,key,snapshotKey,evidence,hasVisibleChange,
                baselineKind:baseline ? "recorded-method-facts" : "legacy-citations-only",
                relatedContext:{changedFile:relative,changedSymbol:symbol,anchorFile:anchor.file,
                    relationship:target.relationship},
                contextFiles:target.contextFiles
            });
        }
    }
    return plan;
}
