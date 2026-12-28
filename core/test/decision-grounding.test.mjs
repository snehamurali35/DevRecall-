import test from "node:test";
import assert from "node:assert/strict";
import { addedCode, checkRule, checkRuleOfCaller } from "../dist/semantic/DeltaFacts.js";
import { checkClaim, outsideTheChange, semanticDecisionKey } from "../dist/semantic/SemanticEvidence.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";
import { addedQuestion } from "../dist/discovery/SpecificQuestions.js";

const complete = "Business fact coverage: complete bounded lexical extraction";
const facts = (...lines) => [...lines.map(line => "Business: " + line), complete];
const order = {reason: "", requirement: "RefundService#refund must call repository.save(order) before payments.refund(order)"};
const symbol = "demo.RefundService#refund(Order)";
const direct = (before, after, decision = order) => ({
    decision: {...decision,id:"DEC-test", source:{file:"RefundService.java",symbol}},
    evidence: [], versions: {before:{facts:before},after:{facts:after}}, hasVisibleChange:true
});
test("same textual order with a conditional save is not proof of preserved ordering", () => {
    const before = facts("Invocation: repository.save(order)", "Invocation: payments.refund(order)");
    const after = facts("Guard: approved", "Invocation: repository.save(order) [inside if approved]", "Invocation: payments.refund(order)");
    const job = direct(before, after);
    assert.equal(checkRule(order,before,after),"changed");
    assert.equal(checkClaim(job),"changed");
    assert.equal(outsideTheChange([job]).size,0);
    const early = facts("Invocation: repository.save(order)", "Guard: suspended", "Return: void [inside if suspended]", "Invocation: payments.refund(order)");
    assert.notEqual(checkClaim(direct(before, early)),"kept");
});
test("independent decision is only skipped when its own complete local evidence supports it", () => {
    const before = facts("Invocation: repository.save(order)", "Invocation: payments.refund(order)");
    const after = facts("Invocation: repository.save(order)", "Invocation: payments.refund(order)", "Invocation: log.info(order)");
    const unchanged = direct(before, after);
    assert.equal(checkClaim(unchanged),"kept");
    assert.equal(outsideTheChange([unchanged]).get(unchanged),unchanged);
    const linked = {...unchanged, relatedContext:{changedFile:"Audit.java",changedSymbol:"demo.Audit#log(Order)",anchorFile:"RefundService.java",relationship:"candidate two-hop call"}};
    assert.equal(outsideTheChange([unchanged,linked]).has(linked),false);
    // The rule of a caller whose own statements do not use the changed method is not concerned.
    assert.equal(checkRuleOfCaller(order,before,"audit",before,after),"kept");
    const changedDeclaration = direct([...before,"Modifier: public"], [...after,"Modifier: private"]);
    assert.equal(outsideTheChange([changedDeclaration]).size,0);
});
test("new steps preserve multiplicity and distinguish changed contexts and field writes", () => {
    const before = facts("Invocation: payments.refund(order)");
    const after = facts("Invocation: payments.refund(order)", "Guard: retry", "Invocation: payments.refund(order) [inside if retry]", "Assignment: this.active = false", "Invocation: audit.record(order)");
    const changes = addedCode(before,after,[]);
    assert.ok(changes.some(x=>x.kind==="count" && x.code==="payments.refund(order)" && x.when==="if retry"));
    assert.ok(changes.some(x=>x.kind==="guard" && x.code==="retry"));
    assert.ok(changes.some(x=>x.code==="this.active = false" && !x.kind));
    assert.ok(changes.some(x=>x.code==="audit.record(order)" && !x.kind));
    const moved = addedCode(before,facts("Invocation: payments.refund(order) [inside if approved]"),[]);
    assert.equal(moved[0].kind,"context");
    assert.equal(moved[0].previousWhen,"");
    assert.deepEqual(addedCode(before.filter(f=>f!==complete),after,[]),[]);
    // The exact new-step citation, not the first arbitrary computed delta.
    const at=changes.findIndex(x=>x.code==="audit.record(order)");
    const q=addedQuestion("M1",{symbol,className:"demo.RefundService",methodName:"refund"},changes[at],{cases:[],earlier:[],changes:[],constants:[]},at);
    assert.deepEqual(q.questions[0].evidenceIds,["M1.N"+(at+1)]);
});
test("record both alternatives and developer-selected intent, exact citations and old/new example", () => {
    const option = (label, requirement) => ({label,reason:label,requirement,consequence:"Refund behavior changes",currentCodeImpact:"Observed call only",proposedCondition:null});
    const alternatives = [option("After approval","RefundService#refund must refund only if approved"),option("Without approval","RefundService#refund must refund without approval")];
    const question = {question:"When may refunds occur?",explanation:"Approval guard observed",category:"business",considerationId:"discovery:approval",options:alternatives};
    const proposal = {question, discoveryOrigin:"ai-discovered",detection:{category:"business",filePath:"/project/RefundService.java",symbol,patternId:"AI_DISCOVERED_CONCERN",lineNumber:8,
        evidence:{citedFacts:[{id:"M1.1",text:"Business: Guard: approved"},{id:"M1.T1",text:"Related caller guard",origin:{file:"Workflow.java",symbol:"demo.Workflow#approve()",relationship:"caller"}}],
            methodFingerprint:"sha256:example",example:{inputs:"approved=false",before:"returns",result:"calls payments.refund(order)"}}}};
    const decision = new DecisionBuilder().build(proposal,{...alternatives[0],intentConfirmed:true,condition:null,expected:"returns"}, "/project");
    const reopened=JSON.parse(JSON.stringify(decision));
    assert.equal(reopened.requirement,alternatives[0].requirement);
    assert.deepEqual(reopened.discoveryContext.alternatives,alternatives);
    assert.equal(reopened.discoveryContext.selected.label,"After approval");
    assert.equal(reopened.discoveryContext.citations[1].origin.file,"Workflow.java");
    assert.equal(reopened.discoveryContext.example.before,"returns");
    assert.equal(reopened.discoveryContext.example.expected,"returns");
    assert.notEqual(semanticDecisionKey(decision),semanticDecisionKey({...decision,discoveryContext:null}));
});

test("an unchanged call count cannot clear a changed approval condition", async () => {
    const {SemanticReviewService} = await import("../dist/semantic/SemanticReviewService.js");
    const old=facts("Guard: approved && paid","Invocation: payments.refund(order) [inside if approved && paid]");
    const now=facts("Guard: approved","Invocation: payments.refund(order) [inside if approved]");
    const job = {...direct(old, now, {reason:"",requirement:"RefundService#refund must call payments.refund(order) only if approved"}),
        key:"test",snapshotKey:"test",baselineKind:"recorded-method-facts",evidence:[
            {id:"C1",kind:"current",text:"Call occurrences: payments.refund = 1"},
            {id:"D1",kind:"delta",text:"Call context changed: payments.refund: approved && paid → approved"}
        ]};
    const provider={generate:async (_prompt,schema)=>{
        if(schema.properties.questions) return {enough:true,missing:"",questions:[]};
        if(schema.properties.statements) return {statements:[]};
        return {results:[{reviewId:"J1",decisionId:"DEC-test",status:"no-conflict-observed",confidence:"high",
            evidenceIds:["J1.C1"],explanation:"There is one call.",consequence:"No conflict observed."}]};
    }};
    // On a bounded change the service must neither manufacture a violation from the broadened
    // case nor claim that the relevant condition holds merely because the count is unchanged.
    const outcomes=await Array.fromAsync(new SemanticReviewService(provider).reviewWithRecovery([job]));
    assert.equal(outcomes.length,1);
    assert.equal(outcomes[0].result?.status,"UNKNOWN");
    assert.equal(outcomes[0].result?.needsReview,true);
});
