import type { Condition } from "../models/Decision.js";

export interface SupportedCheck {
    checkId: string;
    description: string;
    valueType: string;
    operators: string[];
    requiredContext: string[];
    targetKind?: "method";
    allowedAnnotations?: string[];
    configurationFiles?: string[];
}

export function describeCondition(condition: Condition): string {
    if (condition.check === "annotation-presence") {
        return `Explicit ${condition.target?.annotation ?? "annotation"} on the method or its declaring class: ${condition.expected ? "present" : "absent"}`;
    }
    const operators: Record<string, string> = { lte: "≤", gte: "≥", eq: "=" };
    return `${condition.check} ${operators[condition.operator] ?? condition.operator} ${condition.expected}`;
}

/** Validate only registered, executable checks; never run AI-generated logic. */
export function conditionProblem(
    condition: Condition,
    supportedChecks: SupportedCheck[]
): string | undefined {
    const check = supportedChecks.find(item => item.checkId === condition.check);
    if (!check) return `Unsupported check: ${condition.check}`;
    if (!check.operators.includes(condition.operator)) return `Unsupported operator: ${condition.operator}`;

    if (check.valueType === "integer") {
        if (typeof condition.expected !== "number" || !Number.isSafeInteger(condition.expected)) {
            return "The expected value must be an integer.";
        }
        if (condition.target != null) return "This numeric check does not accept a target.";
    } else if (check.valueType === "boolean") {
        if (typeof condition.expected !== "boolean" || condition.operator !== "eq") {
            return "Boolean conditions require a boolean expected value and equality.";
        }
        if (!condition.target || !check.allowedAnnotations?.includes(condition.target.annotation)) {
            return "The annotation target must be registered for this check.";
        }
    } else {
        return "Unsupported condition value type.";
    }

    if (condition.check === "deployment-replicas" &&
        (typeof condition.expected !== "number" || condition.expected < 0 || condition.expected > 2147483647)) {
        return "Replica count must be a non-negative Java integer.";
    }
    return undefined;
}
