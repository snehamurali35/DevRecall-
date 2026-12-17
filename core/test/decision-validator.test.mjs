import test from "node:test";
import assert from "node:assert/strict";
import { DecisionValidator } from "../dist/memory/DecisionValidator.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";

const validator = new DecisionValidator();
const checks = [{
    checkId: "deployment-replicas",
    description: "Replica count",
    valueType: "integer",
    operators: ["lte", "gte", "eq"],
    requiredContext: ["deploymentContext.configuredReplicas"]
}];
const analysis = replicas => ({
    detections: [],
    deploymentContext: replicas === null ? null : {
        configuredReplicas: replicas, deploymentName: "demo", sourceFile: "deployment.yaml"
    }
});
const condition = expected => ({check: "deployment-replicas", operator: "lte", expected});
const decision = (status, monitoringCondition) => ({
    id: "DEC-test", reason: "Single instance confirmed by developer", status,
    condition: monitoringCondition
});

test("accepts a developer-confirmed replica condition that holds", () => {
    assert.deepEqual(validator.validate(decision("accepted", condition(1)), analysis(1), checks), { status: "SATISFIED", actual: 1, expected: 1 });
});

test("retains confirmed intent when its condition is already violated", () => {
    assert.deepEqual(validator.validate(decision("accepted", condition(1)), analysis(3), checks), { status: "VIOLATED", actual: 3, expected: 1 });
});

test("allows independently chosen comparison thresholds", () => {
    assert.doesNotThrow(() => validator.validate(decision("accepted", condition(20)), analysis(3), checks));
});

test("reports unknown without rejecting the confirmed intent when deployment data is missing", () => {
    assert.deepEqual(validator.validate(decision("accepted", condition(1)), analysis(null), checks), { status: "UNKNOWN", actual: null, expected: 1 });
});

for (const status of ["unresolved", "requires-change"]) {
    test(`rejects a monitoring condition on a ${status} decision`, () => {
        assert.throws(() => validator.validate(decision(status, condition(1)), analysis(1), checks), /Only confirmed/);
    });
    test(`records a ${status} decision without monitoring`, () => {
        assert.doesNotThrow(() => validator.validate(decision(status, null), analysis(null), checks));
    });
}

test("unmonitored intent cannot imply implementation correctness", () => {
    assert.deepEqual(validator.validate(decision("accepted", null), analysis(null), checks), { status: "UNMONITORED" });
});

test("rejects unsupported checks, operators and negative replicas", () => {
    for (const bad of [
        { ...condition(1), check: "invented-check" },
        { ...condition(1), operator: "gt" },
        condition(-1)
    ]) {
        assert.throws(() => validator.validate(decision("accepted", bad), analysis(1), checks));
    }
});

test("persists human confirmation rather than raw AI metadata", () => {
    const result = {
        detection: { filePath: "/project/src/RateLimiter.java", symbol: "RateLimiter#buckets", patternId: "MUTABLE_IN_MEMORY_STATE" },
        question: { category: "state-management", question: "Must state be shared?" }
    };
    const selected = {
        label: "Single instance",
        reason: "We guarantee a single instance until migration",
        consequence: "Local counters are independent across replicas",
        intentConfirmed: true,
        currentCodeImpact: "Given the supplied evidence, the counters are local.",
        condition: condition(1)
    };
    const saved = new DecisionBuilder().build(result, selected, "/project");
    assert.equal(saved.reason, selected.reason);
    assert.equal(saved.status, "accepted");
    assert.deepEqual(saved.condition, condition(1));
    assert.equal(saved.source.file, "src/RateLimiter.java");
});

test("confirmation status does not change when the configuration violates intent", () => {
    const result = {
        detection: { filePath: "/project/src/RateLimiter.java", symbol: "RateLimiter#buckets", patternId: "MUTABLE_IN_MEMORY_STATE" },
        question: { category: "state-management", question: "What deployment is intended?" }
    };
    const selected = {
        label: "One instance", reason: "One instance",
        consequence: "Local counters would diverge", currentCodeImpact: "Counters are stored locally",
        intentConfirmed: true, condition: condition(1)
    };
    const saved = new DecisionBuilder().build(result, selected, "/project");
    assert.equal(saved.status, "accepted");
    assert.equal(validator.validate(saved, analysis(3), checks).status, "VIOLATED");
    assert.equal(saved.status, "accepted");
    assert.equal(validator.validate(saved, analysis(1), checks).status, "SATISFIED");
});

test("not sure records unresolved intent and no monitoring condition", () => {
    const result = {
        detection: { filePath: "/project/src/RateLimiter.java", symbol: "RateLimiter#buckets", patternId: "MUTABLE_IN_MEMORY_STATE" },
        question: { category: "state-management", question: "What deployment is intended?" }
    };
    const selected = {
        label: "Not sure", reason: "Unknown", consequence: "Separate counters",
        currentCodeImpact: "Unknown", intentConfirmed: false, condition: null
    };
    const saved = new DecisionBuilder().build(result, selected, "/project");
    assert.equal(saved.status, "unresolved");
    assert.equal(validator.validate(saved, analysis(3), checks).status, "UNMONITORED");
});
