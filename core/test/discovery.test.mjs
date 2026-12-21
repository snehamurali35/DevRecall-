import test from "node:test";
import assert from "node:assert/strict";
import { DiscoveryService } from "../dist/discovery/DiscoveryService.js";
import { isQuestionCurrent, isQuestionReviewed, methodFingerprint, summarizeDiscoveryFeedback, reviewSignature } from "../dist/discovery/DiscoveryEvidence.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";
import { DecisionValidator } from "../dist/memory/DecisionValidator.js";

const file = "/project/RefundService.java";
const method = {
    symbol:"demo.RefundService#processRefund(String)", className:"demo.RefundService",
    methodName:"processRefund", lineNumber:10, annotations:[], unresolvedAnnotations:[],
    calls:["paymentGateway.refund","orderEvents.publishRefunded"], hasBody:true,
    statementKinds:["ExpressionStmt","ExpressionStmt"], modifiers:["public"], returnType:"void",
    bodyFingerprint:"sha256:fixture-before"
};
const annotation = "org.springframework.transaction.annotation.Transactional";
const checks = [
    {checkId:"deployment-replicas",valueType:"integer",operators:["lte"]},
    {checkId:"annotation-presence",valueType:"boolean",operators:["eq"], targetKind:"method", allowedAnnotations:[annotation]}
];
const output = (methods = [method], decisions = []) => ({
    analysis:{detections:[], deploymentContext:null, sourceFacts:{filePath:file, methods}},
    memory:{schemaVersion:1,decisions}, verificationResults:[]
});
const answer = {label:"The refund must not happen twice",reason:"Retries may occur",
    consequence:"The external effect might repeat",currentCodeImpact:"The call name suggests a refund, but its contract is unknown.",
    proposedCondition:null};
const candidate = {
    anchor:"M1",evidenceIds:["M1.1","M1.2"], category:"reliability",concernKey:"retry-idempotency",
    impact:"high",confidence:"high",question:"What should happen if this refund operation is retried?",
    explanation:"If the named refund call performs an external effect, a repeat could duplicate it.",
    options:[answer,{...answer,label:"Repeats are acceptable"}]
};
const service = (...questions) => new DiscoveryService({generate:async () => ({questions})});
const run = (questions, input = output()) => service(...questions).generate(input,"/project",checks,[],3);
const selection = {label:answer.label,reason:answer.label,consequence:answer.consequence,currentCodeImpact:answer.currentCodeImpact,
    intentConfirmed:true,condition:null};

test("discovers a concern when there are zero catalogued detections", async () => {
    const [q] = await run([candidate]);
    assert.equal(q.discoveryOrigin,"ai-discovered");
    assert.equal(q.detection.patternId,"AI_DISCOVERED_CONCERN");
    assert.equal(q.detection.symbol,method.symbol);
    assert.deepEqual(q.detection.evidence.citations,["Call: paymentGateway.refund","Call: orderEvents.publishRefunded"]);
    assert.equal(q.question.options[0].proposedCondition,null);
});

test("rejects made-up evidence and cross-method citations", async () => {
    for(const ids of [["M99.1"],["M1.1","M2.1"]]) {
        assert.deepEqual(await run([{...candidate,evidenceIds:ids}]),[]);
    }
});

test("suppresses low-confidence, low-impact and non-distinct options", async () => {
    for(const variation of [{confidence:"low"},{impact:"low"},{options:[answer,answer]}]) {
        assert.deepEqual(await run([{...candidate,...variation}]),[]);
    }
});

test("drops invented and detector-dependent checks but retains the observation", async () => {
    for(const proposedCondition of [
        {check:"invented",operator:"eq",expected:true},
        {check:"deployment-replicas",operator:"lte",expected:1}
    ]) {
        const [q] = await run([{...candidate,options:[{...answer,proposedCondition},candidate.options[1]]}]);
        assert.equal(q.question.options[0].proposedCondition,null);
    }
});

test("permits a registered structural method check as a candidate", async () => {
    const proposedCondition = {check:"annotation-presence",operator:"eq",expected:true,target:{annotation}};
    const [q] = await run([{...candidate,options:[{...answer,proposedCondition},candidate.options[1]]}]);
    assert.deepEqual(q.question.options[0].proposedCondition,proposedCondition);
});

test("refreshes questions when implementation fingerprint changes; moving lines is fine", async () => {
    const [q] = await run([candidate]);
    assert.ok(isQuestionCurrent(q,output([{...method,lineNumber:99}])));
    assert.ok(!isQuestionCurrent(q,output([{...method,bodyFingerprint:"new"}])));
    assert.ok(!isQuestionCurrent(q,output([])));
    assert.notEqual(reviewSignature(output(),true,"/project",file),reviewSignature(output([{...method,bodyFingerprint:"new"}]),true,"/project",file));
});

test("records confirmed intent and suppresses same accepted concern on later changes", async () => {
    const [q] = await run([candidate]);
    const d = new DecisionBuilder().build(q,selection,"/project");
    assert.equal(d.status,"accepted");
    assert.equal(d.condition,null);
    assert.equal(d.source.fingerprint,methodFingerprint(method));
    assert.ok(d.evidence.includes("Evidence: Call: paymentGateway.refund"));
    assert.equal(new DecisionValidator().validate(d,output().analysis,checks).status,"UNMONITORED");
    assert.ok(isQuestionReviewed(q,output([method],[d]),"/project"));
    assert.deepEqual(await run([candidate],output([{...method,bodyFingerprint:"changed"}],[d])),[]);
});

test("dismissal persists, suppresses same evidence and permits review of changed evidence", async () => {
    const [q] = await run([candidate]);
    const d = new DecisionBuilder().build(q,{...selection,intentConfirmed:false,dismissed:true},"/project");
    assert.equal(d.status,"dismissed");
    assert.equal(d.requirement,null);
    assert.deepEqual(await run([candidate],output([method],[d])),[]);
    assert.equal((await run([candidate],output([{...method,bodyFingerprint:"changed"}],[d]))).length,1);
    assert.equal(summarizeDiscoveryFeedback(output([method],[d]))[0].dismissed,1);
});

test("duplicate question text is suppressed, prioritizing impact and respecting budget", async () => {
    const qs = await run([{...candidate,impact:"medium",concernKey:"other"},candidate]);
    assert.equal(qs.length,1);
    assert.equal(qs[0].question.considerationId,"discovery:retry-idempotency");
    assert.deepEqual(await service(candidate).generate(output(),"/project",checks,[],0),[]);
});

test("no model invocation for missing bodies, unresolved anchors or files outside project", async () => {
    const never = new DiscoveryService({generate:async () => { throw Error("unexpected"); }});
    for(const input of [output([{...method,hasBody:false}]),output([]),output([method,method])]) {
        assert.deepEqual(await never.generate(input,"/project",checks,[],2),[]);
    }
    assert.deepEqual(await never.generate(output(),"/other",checks,[],2),[]);
});

test("uses cross-method feedback counts without sending unrelated reasons or raw bodies", async () => {
    const [q] = await run([candidate]);
    const d = new DecisionBuilder().build(q,selection,"/project");
    const other = {...d,source:{...d.source,symbol:"demo.Other#method()",file:"Other.java"},
        reason:"private unrelated reason"};
    let prompt;
    const local = new DiscoveryService({generate:async (text,format) => {
        prompt = text;
        assert.equal(format.properties.questions.type,"array");
        return {questions:[]};
    }});
    await local.generate(output([method],[other]),"/project",checks,[],2);
    assert.match(prompt,/"confirmed":1/);
    assert.doesNotMatch(prompt,/private unrelated reason|fixture-before/);
});

test("does not accept AI concern at already reviewed symbol with known concern key", async () => {
    const [q] = await run([candidate]);
    const d = new DecisionBuilder().build(q,selection,"/project");
    const other = {...d,source:{...d.source,patternId:"KNOWN_PATTERN"},considerationId:"retry-idempotency"};
    assert.deepEqual(await run([candidate],output([method],[other])),[]);
});

test("initial discovery receives the same redacted call context",async()=>{
    const guarded={...method,calls:["paymentGateway.refund"],semanticShapeComplete:true,semanticShape:[
        "BlockStmt","  IfStmt","    NameExpr","      SimpleName: approved","    ExpressionStmt","      MethodCallExpr",
        "        NameExpr","          SimpleName: paymentGateway","        SimpleName: refund"
    ]};
    let sawContext=false;
    const reviewer=new DiscoveryService({generate:async(prompt)=>{
        sawContext=prompt.includes("Call context: paymentGateway.refund · if-then(cond: approved)");
        return {questions:[]};
    }});
    await reviewer.generate(output([guarded]),"/project",checks,[],3);
    assert.equal(sawContext,true);
});
