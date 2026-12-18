import type { AnalyzerOutput } from "../models/Analysis.js";
export declare function fileFingerprint(file: string): Promise<string>;
export declare class AnalyzerClient {
    private readonly analyzerPath;
    constructor(analyzerPath: string);
    analyze(filePath: string, projectRoot: string): Promise<AnalyzerOutput>;
}
