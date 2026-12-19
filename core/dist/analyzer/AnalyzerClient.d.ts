import type { AnalyzerOutput, SourceFacts } from "../models/Analysis.js";
export declare function fileFingerprint(file: string): Promise<string>;
export declare class AnalyzerClient {
    private readonly analyzerPath;
    constructor(analyzerPath: string);
    indexProject(projectRoot: string): Promise<{
        sources: SourceFacts[];
        skipped: number;
        truncated: boolean;
    }>;
    analyze(filePath: string, projectRoot: string): Promise<AnalyzerOutput>;
}
