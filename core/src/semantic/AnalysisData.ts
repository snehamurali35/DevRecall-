import path from "node:path";
import type { MethodFacts } from "../models/Analysis.js";
import type { DependencyIndex, MethodEntry } from "../dependencies/DependencyIndex.js";
import type { AnalysisData, ProjectMethod } from "./AnalysisSandbox.js";
import { reviewedMethod, type SemanticReviewJob } from "./SemanticEvidence.js";
import { constantsOf } from "./ShownValues.js";

const MAX_FILES = 60;
const MAX_METHODS = 300;
const MAX_SHAPE_LINES = 12000;

const propertiesUsed = (method: MethodFacts, mode: "READ" | "WRITE") =>
    [...new Set((method.dataAccesses ?? []).filter(access => access.mode.split("_").includes(mode)).map(access => access.key))];

/** Only analyzer facts from files verified against disk, nearest to the changed method first. */
export async function analysisData(job: SemanticReviewJob, index: DependencyIndex | undefined,
                                   isCurrent: ((file: string) => Promise<boolean>) | undefined): Promise<AnalysisData> {
    const { file, symbol } = reviewedMethod(job);
    const name = symbol.replace(/\(.*$/, "").split("#").pop() ?? symbol;
    const version = (v: { facts: string[]; calls?: string[]; shape?: string[] | null }) => ({
        symbol, name, facts: v.facts, shape: v.shape ?? null, constants: Object.fromEntries(constantsOf(v.facts)),
        calls: v.calls ?? v.facts.flatMap(text => /^Lexical call \d+: (.+)$/.exec(text)?.[1] ?? [])
    });
    const data: AnalysisData = {
        requirement: job.decision.requirement ?? job.decision.reason,
        before: job.versions?.before ? version(job.versions.before) : null,
        after: version(job.versions?.after ?? { facts: job.evidence.filter(f => f.kind === "current").map(f => f.text) }),
        delta: job.evidence.filter(fact => fact.kind === "delta").map(fact => fact.text),
        methods: [], truncated: false
    };
    if (!index) return data;

    const linked = new Set([index.relative(file), index.relative(job.decision.source.file),
        ...[...index.callers(file, symbol), ...index.callees(file, symbol), ...index.targets(file, symbol)].map(entry => entry.file)]);
    const directory = path.posix.dirname(index.relative(file) ?? "");
    const rank = (entry: MethodEntry) => linked.has(entry.file) ? 0 : path.posix.dirname(entry.file) === directory ? 1 : 2;
    const entries = index.allMethods().sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file));
    const verified = new Map<string, boolean>();
    let lines = 0;
    for (const entry of entries) {
        if (!verified.has(entry.file)) {
            if (verified.size >= MAX_FILES) { data.truncated = true; continue; }
            verified.set(entry.file, isCurrent ? await isCurrent(entry.file).catch(() => false) : true);
        }
        if (!verified.get(entry.file)) { data.truncated = true; continue; }
        const { method, links } = entry;
        const shape = method.hasBody && method.semanticShapeComplete && method.semanticShape?.length ? method.semanticShape : null;
        if (data.methods.length >= MAX_METHODS || lines + (shape?.length ?? 0) > MAX_SHAPE_LINES) { data.truncated = true; break; }
        lines += shape?.length ?? 0;
        const item: ProjectMethod = { file: entry.file, symbol: method.symbol, owner: links.ownerType, name: links.methodName,
            annotations: [...method.annotations, ...method.unresolvedAnnotations, ...(method.annotationValues ?? [])], calls: method.calls,
            returnType: method.returnType ?? "", shape, parameters: method.parameterNames ?? [],
            constants: Object.fromEntries((method.constants ?? []).flatMap(use => use.value === null ? [] : [[use.name, use.value]])),
            reads: propertiesUsed(method, "READ"), writes: propertiesUsed(method, "WRITE") };
        data.methods.push(item);
    }
    return data;
}
