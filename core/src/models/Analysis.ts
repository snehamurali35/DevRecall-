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

export interface AnalyzerOutput {
    analysis: AnalysisResult;
    memory: {
        schemaVersion: number;
        decisions: Record<string, unknown>[];
    };
    verificationResults: Record<string, unknown>[];
}