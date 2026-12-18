import type { AnalysisResult } from "../models/Analysis.js";
import type { Condition, Decision } from "../models/Decision.js";
import type { SupportedCheck } from "./MonitoringCondition.js";
type CheckValue = number | boolean;
/** SATISFIED refers only to the monitored condition, not the whole requirement. */
export type ConditionEvaluation = {
    status: "SATISFIED" | "VIOLATED";
    actual: CheckValue;
    expected: CheckValue;
} | {
    status: "UNKNOWN";
    actual: null;
    expected: CheckValue;
};
export type DecisionEvaluation = ConditionEvaluation | {
    status: "UNMONITORED";
};
export declare class DecisionValidator {
    currentValue(check: string | Condition, analysis: AnalysisResult, symbol?: string): CheckValue | undefined;
    validate(decision: Decision, analysis: AnalysisResult, checks: SupportedCheck[]): DecisionEvaluation;
    evaluateCondition(condition: Condition, analysis: AnalysisResult, checks: SupportedCheck[], symbol?: string): ConditionEvaluation;
}
export {};
