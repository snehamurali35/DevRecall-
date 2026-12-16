import type { Detection, AnalyzerOutput } from "../models/Analysis.js";
export declare class PromptBuilder {
    build(detection: Detection, analyzerOutput: AnalyzerOutput, knowledge: unknown, supportedChecks: unknown): string;
}
