import type { DecisionMemory } from "./Decision.js";
export interface Detection {
    patternId: string;
    category: string;
    filePath: string;
    className: string;
    fieldName: string;
    symbol: string;
    lineNumber: number;
    evidence: Record<string, unknown>;
}

export interface DeploymentContext {
    deploymentName: string;
    configuredReplicas: number | null;
    sourceFile: string;
}

export interface AnalysisResult {
    detections: Detection[];
    deploymentContext: DeploymentContext | null;
}
export interface VerificationResult {
    decisionId: string;
    title: string;
    status: "SATISFIED" | "VIOLATED" | "UNKNOWN";
    reason: string;
    expected: number | null;
    actual: number | null;
    consequence: string;
}
export interface AnalyzerOutput {
    analysis: AnalysisResult;
    memory: DecisionMemory;
    verificationResults: VerificationResult[];
}

