import type { AnalysisResult } from "../models/Analysis.js";
import type { Condition, Decision } from "../models/Decision.js";
import type { SupportedCheck } from "./MonitoringCondition.js";
/**
 * A check result is separate from confirmation of intent. SATISFIED means
 * only that the specific monitored condition holds, not that the entire
 * implementation satisfies a business or architectural requirement.
 */
export type ConditionEvaluation = {
    status: "SATISFIED" | "VIOLATED";
    actual: number;
    expected: number;
} | {
    status: "UNKNOWN";
    actual: null;
    expected: number;
};
export type DecisionEvaluation = ConditionEvaluation | {
    status: "UNMONITORED";
};
export declare class DecisionValidator {
    currentValue(check: string, analysis: AnalysisResult): number | undefined;
    validate(decision: Decision, analysis: AnalysisResult, supportedChecks: SupportedCheck[]): DecisionEvaluation;
    evaluateCondition(condition: Condition, analysis: AnalysisResult, supportedChecks: SupportedCheck[]): ConditionEvaluation;
}
