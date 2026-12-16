import type { AnalyzerOutput } from "../models/Analysis.js";
export declare class AnalyzerClient {
    private readonly analyzerPath;
    constructor(analyzerPath: string);
    analyze(filePath: string, projectRoot: string): Promise<AnalyzerOutput>;
}
