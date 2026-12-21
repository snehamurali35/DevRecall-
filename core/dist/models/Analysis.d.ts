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
export interface DataAccess {
    key: string;
    mode: "READ" | "WRITE" | "READ_WRITE";
    kind: "accessor-candidate" | "field-candidate" | "declared-field";
    context: string;
}
export interface MethodFacts {
    symbol: string;
    className: string;
    methodName: string;
    lineNumber: number;
    annotations: string[];
    unresolvedAnnotations: string[];
    calls: string[];
    hasBody?: boolean;
    statementKinds?: string[];
    modifiers?: string[];
    returnType?: string;
    bodyFingerprint?: string;
    semanticShape?: string[];
    semanticShapeComplete?: boolean;
    dataAccesses?: DataAccess[];
    behaviorFacts?: string[];
    dataAccessComplete?: boolean;
    businessFactsComplete?: boolean;
}
export interface MethodLinks {
    symbol: string;
    ownerType: string;
    methodName: string;
    arity: number;
    varargs: boolean;
    calls: {
        targetType: string;
        methodName: string;
        arity: number;
    }[];
}
export interface SourceFacts {
    filePath: string;
    methods: MethodFacts[];
    methodLinks?: MethodLinks[];
    contentFingerprint?: string | null;
}
export interface AnalysisResult {
    detections: Detection[];
    deploymentContext: DeploymentContext | null;
    sourceFacts?: SourceFacts | null;
}
export interface VerificationResult {
    decisionId: string;
    title: string;
    status: "SATISFIED" | "VIOLATED" | "UNKNOWN";
    reason: string;
    expected: number | boolean | null;
    actual: number | boolean | null;
    consequence: string;
}
export interface AnalyzerOutput {
    analysis: AnalysisResult;
    memory: DecisionMemory;
    verificationResults: VerificationResult[];
    analyzedContentFingerprint?: string;
}
