import { conditionProblem } from "./MonitoringCondition.js";
/** Add context readers as supported Java verification handlers are introduced. */
const contextReaders = {
    "deployment-replicas": analysis => {
        const replicas = analysis.deploymentContext?.configuredReplicas;
        return typeof replicas === "number" &&
            Number.isSafeInteger(replicas) && replicas >= 0 && replicas <= 2147483647
            ? replicas : undefined;
    }
};
export class DecisionValidator {
    currentValue(check, analysis) {
        return Object.hasOwn(contextReaders, check)
            ? contextReaders[check](analysis)
            : undefined;
    }
    validate(decision, analysis, supportedChecks) {
        if (!decision.reason.trim()) {
            throw new Error("A developer-confirmed reason is required.");
        }
        if (!["accepted", "requires-change", "unresolved"].includes(decision.status)) {
            throw new Error("Invalid decision status.");
        }
        if (decision.status !== "accepted" && decision.condition !== null) {
            throw new Error("Only confirmed intents may have monitoring conditions.");
        }
        if (!decision.condition) {
            return { status: "UNMONITORED" };
        }
        // A currently violated condition is valid as a requirement.
        // Do not force a developer to change their intent to match existing code.
        return this.evaluateCondition(decision.condition, analysis, supportedChecks);
    }
    evaluateCondition(condition, analysis, supportedChecks) {
        const problem = conditionProblem(condition, supportedChecks);
        if (problem) {
            throw new Error(problem);
        }
        const actual = this.currentValue(condition.check, analysis);
        if (actual === undefined) {
            return { status: "UNKNOWN", actual: null, expected: condition.expected };
        }
        const compare = {
            lte: () => actual <= condition.expected,
            gte: () => actual >= condition.expected,
            eq: () => actual === condition.expected
        };
        if (!Object.hasOwn(compare, condition.operator)) {
            throw new Error(`No deterministic comparison for ${condition.operator}.`);
        }
        const satisfied = compare[condition.operator]();
        return {
            status: satisfied ? "SATISFIED" : "VIOLATED",
            actual,
            expected: condition.expected
        };
    }
}
