import path from "node:path";
export function locateHistoricalMethod(facts, root, file, job) {
    const expected = path.resolve(root, job.relatedContext?.changedFile ?? job.decision.source.file);
    const relative = path.relative(root, expected);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative) ||
        !facts || path.resolve(facts.filePath) !== expected || path.resolve(file) !== expected)
        return undefined;
    const symbol = job.relatedContext?.changedSymbol ?? job.decision.source.symbol;
    const matches = facts.methods.filter(method => method.symbol === symbol && method.hasBody === true);
    if (matches.length !== 1 || !Number.isInteger(matches[0].lineNumber) || matches[0].lineNumber < 1)
        return undefined;
    return { file: expected, symbol, lineNumber: matches[0].lineNumber };
}
