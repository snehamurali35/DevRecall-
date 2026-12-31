import type { AnalysisResult } from "../models/Analysis.js";
import type { Condition, Decision } from "../models/Decision.js";
import type { SupportedCheck } from "./MonitoringCondition.js";
import { conditionProblem } from "./MonitoringCondition.js";

type CheckValue = number | boolean;

/** SATISFIED refers only to the monitored condition, not the whole requirement. */
export type ConditionEvaluation =
    | { status: "SATISFIED" | "VIOLATED"; actual: CheckValue; expected: CheckValue }
    | { status: "UNKNOWN"; actual: null; expected: CheckValue };
export type DecisionEvaluation = ConditionEvaluation | { status: "UNMONITORED" };

type ContextReader = (analysis: AnalysisResult, condition?: Condition, symbol?: string) => CheckValue | undefined;
const contextReaders: Record<string, ContextReader> = {
    "deployment-replicas": analysis => {
        const replicas = analysis.deploymentContext?.configuredReplicas;
        return typeof replicas === "number" &&
            Number.isSafeInteger(replicas) && replicas >= 0 && replicas <= 2147483647
            ? replicas : undefined;
    },
    "annotation-presence": (analysis, condition, symbol) => {
        const annotation = condition?.target?.annotation;
        if (!annotation || !symbol) return undefined;
        const matches = analysis.sourceFacts?.methods.filter(method => method.symbol === symbol) ?? [];
        if (matches.length !== 1) return undefined;
        const method = matches[0];
        if (method.annotations.includes(annotation)) return true;
        const simpleName = annotation.split(".").at(-1) ?? "";
        return method.unresolvedAnnotations.includes(simpleName) ? undefined : false;
    }
};

export class DecisionValidator {
    currentValue(check: string | Condition, analysis: AnalysisResult, symbol?: string): CheckValue | undefined {
        const id = typeof check === "string" ? check : check.check;
        return Object.hasOwn(contextReaders, id)
            ? contextReaders[id](analysis, typeof check === "string" ? undefined : check, symbol)
            : undefined;
    }

    validate(decision: Decision, analysis: AnalysisResult, checks: SupportedCheck[]): DecisionEvaluation {
        if (!decision.reason.trim()) throw new Error("A developer-confirmed reason is required.");
        if (!["accepted", "requires-change", "unresolved", "dismissed", "superseded", "observed"].includes(decision.status)) {
            throw new Error("Invalid decision status.");
        }
        if (decision.status !== "accepted" && decision.condition !== null) {
            throw new Error("Only confirmed intents may have monitoring conditions.");
        }
        if (!decision.condition) return { status: "UNMONITORED" };
        return this.evaluateCondition(decision.condition, analysis, checks, decision.source?.symbol);
    }

    evaluateCondition(
        condition: Condition, analysis: AnalysisResult, checks: SupportedCheck[], symbol?: string
    ): ConditionEvaluation {
        const problem = conditionProblem(condition, checks);
        if (problem) throw new Error(problem);
        const actual = this.currentValue(condition, analysis, symbol);
        const expected = condition.expected;
        if (actual === undefined || typeof actual !== typeof expected) {
            return { status: "UNKNOWN", actual: null, expected };
        }

        let satisfied: boolean;
        if (condition.operator === "eq") {
            satisfied = actual === expected;
        } else if (typeof actual === "number" && typeof expected === "number") {
            if (condition.operator === "lte") satisfied = actual <= expected;
            else if (condition.operator === "gte") satisfied = actual >= expected;
            else throw new Error(`No deterministic comparison for ${condition.operator}.`);
        } else {
            throw new Error("Only equality can compare boolean conditions.");
        }
        return { status: satisfied ? "SATISFIED" : "VIOLATED", actual, expected };
    }
}
