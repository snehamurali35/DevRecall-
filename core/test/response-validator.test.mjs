import test from "node:test";
import assert from "node:assert/strict";
import { ResponseValidator } from "../dist/ai/ResponseValidator.js";

const validator = new ResponseValidator();
const checks = [{
    checkId: "deployment-replicas", description: "Replica count", valueType: "integer",
    operators: ["lte", "gte", "eq"], requiredContext: ["deploymentContext.configuredReplicas"]
}];
const condition = { check: "deployment-replicas", operator: "lte", expected: 1 };
const answer = {label: "One instance", reason: "Local state might be sufficient", consequence: "Separate counters", currentCodeImpact: "Counters are stored locally", proposedCondition: condition};
const response = first => ({questions: [{
    category: "state-management", considerationId: "state-sharing",
    question: "Must state be shared?", explanation: "Local counters are independent",
    options: [first, { ...answer, label: "Independent state", proposedCondition: null }]
}]});

test("parses a raw suggestion without AI-assigned disposition", () => {
    const result = validator.validate(response(answer), checks);
    assert.deepEqual(result[0].options[0].proposedCondition, condition);
    assert.equal("disposition" in result[0].options[0], false);
});

test("rejects an old-schema answer containing a disposition", () => {
    assert.throws(() => validator.validate(response({ ...answer, disposition: "accepted" }), checks));
});

test("removes an unsupported proposed check but retains the question", () => {
    const result = validator.validate(response({
        ...answer, proposedCondition: { ...condition, check: "invented-check" }
    }), checks);
    assert.equal(result.length, 1);
    assert.equal(result[0].options[0].proposedCondition, null);
});

test("accepts registered boolean source checks and removes invalid targets", () => {
    const annotation = "org.springframework.transaction.annotation.Transactional";
    const check = {checkId:"annotation-presence", description:"Annotation", valueType:"boolean",
        operators:["eq"], requiredContext:["sourceFacts.methods"], allowedAnnotations:[annotation]};
    const proposedCondition = {check:"annotation-presence", operator:"eq", expected:true, target:{annotation}};
    const valid = validator.validate(response({...answer, proposedCondition}), [...checks,check]);
    assert.deepEqual(valid[0].options[0].proposedCondition, proposedCondition);
    const invalid = validator.validate(response({...answer, proposedCondition:{...proposedCondition,target:{annotation:"invented.Annotation"}}}), [...checks,check]);
    assert.equal(invalid[0].options[0].proposedCondition, null);
});
