import { INVESTIGATED_PREFIX } from "../discovery/Provenance.js";
import { methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import { eligibleDecision, type DependencyIndex } from "../dependencies/DependencyIndex.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { Decision, DecisionDependency } from "../models/Decision.js";
import { dataFacts } from "../semantic/BusinessFacts.js";
import { dataSemanticFacts, referenceSemanticFacts, semanticFacts, wholeShape } from "../semantic/SemanticEvidence.js";
import { recordedWithValues, showsValues } from "../semantic/ShownValues.js";

export interface BackfillResult { decisions: Decision[]; filled: string[]; changed: string[] }

/**
 * Decisions saved before values were recorded can get them from today's code, but only where the
 * method is byte for byte the one that was confirmed. A changed method may already hold a new value,
 * and recording that as the old one would hide exactly what a review must find.
 */
export function addRecordedValues(decisions: Decision[], index: DependencyIndex): BackfillResult {
    const filled: string[] = [], changed: string[] = [];
    const same = (file: string, symbol: string, fingerprint: string): MethodFacts | undefined => {
        const method = index.method(file, symbol)?.method;
        return method && showsValues(method) && methodFingerprint(method) === fingerprint ? method : undefined;
    };
    const dependency = (d: Decision, item: DecisionDependency): DecisionDependency => {
        const method = recordedWithValues(item.facts) ? undefined : same(item.file, item.symbol, item.methodFingerprint);
        if (!method) return item;
        const kind = item.relationship.startsWith(INVESTIGATED_PREFIX) ? item.relationship.slice(INVESTIGATED_PREFIX.length) : "";
        const facts = kind.startsWith("data:") ? [...new Set([kind.slice(5), ...(d.dataKeys ?? [])].flatMap(key => dataSemanticFacts(method, key)))]
            : kind.startsWith("reference:") ? referenceSemanticFacts(method, kind.slice(10)) : semanticFacts(method);
        return { ...item, facts, ...wholeShape(method) };
    };
    const updated = decisions.map(d => {
        const baseline = d.semanticBaseline;
        if (!eligibleDecision(d) || !Array.isArray(baseline?.facts) || recordedWithValues(baseline.facts)) return d;
        const method = same(d.source.file, d.source.symbol, baseline.methodFingerprint);
        if (!method) { changed.push(d.id); return d; }
        filled.push(d.id);
        return { ...d, dependencies: [...(d.dependencies ?? []).map(item => dependency(d, item)), ...index.captureConstants(d.source.file, d.source.symbol)],
            semanticBaseline: { ...baseline, ...wholeShape(method),
                facts: [...new Set([...(d.dataKeys ?? []).flatMap(key => dataFacts(method, key)), ...semanticFacts(method)])] } };
    });
    return { decisions: updated, filled, changed };
}
