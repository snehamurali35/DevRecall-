import type { Condition } from "../models/Decision.js";

export interface SupportedCheck {
    checkId: string;
    description: string;
    valueType: string;
    operators: string[];
    requiredContext: string[];
}

/** A structurally valid candidate is not necessarily a meaningful decision. */
export function conditionProblem(
    condition: Condition,
    supportedChecks: SupportedCheck[]
): string | undefined {
    const check = supportedChecks.find(item => item.checkId === condition.check);
    if (!check) {
        return `Unsupported check: ${condition.check}`;
    }
    if (!check.operators.includes(condition.operator)) {
        return `Unsupported operator: ${condition.operator}`;
    }
    if (check.valueType !== "integer" || !Number.isSafeInteger(condition.expected)) {
        return "The expected value must be a supported integer.";
    }
    if (condition.check === "deployment-replicas" &&
        (condition.expected < 0 || condition.expected > 2147483647)) {
        return "Replica count must be a non-negative Java integer.";
    }
    return undefined;
}
