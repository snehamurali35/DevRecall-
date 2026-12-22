import path from "node:path";
import type { SourceFacts } from "../models/Analysis.js";
import type { SemanticReviewJob } from "./SemanticEvidence.js";

/** Resolve a method location from the current analyzed file, never from model text. */
export interface HistoricalLocation {
    file: string;
    symbol: string;
    lineNumber: number;
}

export function locateHistoricalMethod(
    facts: SourceFacts | null | undefined, root: string, file: string, job: SemanticReviewJob
): HistoricalLocation | undefined {
    const expected = path.resolve(root,job.relatedContext?.changedFile ?? job.decision.source.file);
    const relative = path.relative(root,expected);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative) ||
        !facts || path.resolve(facts.filePath) !== expected || path.resolve(file) !== expected) return undefined;
    const symbol = job.relatedContext?.changedSymbol ?? job.decision.source.symbol;
    if (job.constant) {
        const line = facts.constants?.find(item => item.key === job.constant)?.lineNumber ?? 1;
        return {file:expected,symbol,lineNumber:Math.max(1,line)};
    }
    const matches = facts.methods.filter(method => method.symbol === symbol && (method.hasBody === true || Boolean(method.annotationValues?.length)));
    if (matches.length !== 1 || !Number.isInteger(matches[0].lineNumber) || matches[0].lineNumber < 1) return undefined;
    return {file:expected,symbol,lineNumber:matches[0].lineNumber};
}
