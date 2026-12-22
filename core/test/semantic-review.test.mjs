import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";
import { planSemanticReviews, captureSemanticBaseline, semanticDecisionKey } from "../dist/semantic/SemanticEvidence.js";
import { SemanticReviewService, partitionSemanticReviews } from "../dist/semantic/SemanticReviewService.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";

const file="/project/RefundService.java", symbol="demo.RefundService#processRefund(String)";
const before={symbol,className:"demo.RefundService",methodName:"processRefund",lineNumber:10,
    annotations:[],unresolvedAnnotations:[],calls:["paymentGateway.refund","orderEvents.publishRefunded"],
    hasBody:true,statementKinds:["ExpressionStmt","ExpressionStmt"],modifiers:["public"],returnType:"void",
    bodyFingerprint:"sha256:before",semanticShape:["BlockStmt","  ExpressionStmt"],semanticShapeComplete:true};
const after={...before,calls:["paymentGateway.refund","paymentGateway.refund","orderEvents.publishRefunded"],
    statementKinds:["ExpressionStmt","ExpressionStmt","ExpressionStmt"],bodyFingerprint:"sha256:after"};
const source = (method=before) => ({detections:[],deploymentContext:null,sourceFacts:{filePath:file,methods:method?[method]:[]}});
const baseline=captureSemanticBaseline(source(),file,symbol);
const decision={id:"DEC-test",category:"new-category",title:"Can a refund happen twice?",reason:"No, each refund must be issued at most once.",
    requirement:"A refund must not be processed twice",assumption:null,discoveryOrigin:"ai-discovered",
    considerationId:"discovery:duplicate-refund",source:{file:"RefundService.java",symbol,
        fingerprint:methodFingerprint(before),patternId:"AI_DISCOVERED_CONCERN"},
    status:"accepted",condition:null,consequence:"Duplicate refunds",
    evidence:["Evidence: Call: paymentGateway.refund","Evidence: Call: orderEvents.publishRefunded"],semanticBaseline:baseline};
const output=(method=after,decisions=[decision])=>({analysis:source(method),memory:{schemaVersion:1,decisions},verificationResults:[]});
const plan=(method=after,decisions=[decision])=>planSemanticReviews(output(method,decisions),"/project",file);
const job=()=>plan().jobs[0];
function refs(j){
    return [j.evidence.find(f=>f.kind==="current"&&f.text.includes("paymentGateway.refund = 2")).id,
        j.evidence.find(f=>f.kind==="added"&&f.text.includes("paymentGateway.refund = 2")).id];
}
const conflict={status:"potential-conflict",confidence:"high",explanation:"Two lexical paymentGateway.refund calls may repeat the external operation.",
    consequence:"The order could be refunded twice if both calls execute."};
const service=response=>new SemanticReviewService({generate:async()=>({results:[{
    ...response,reviewId:"J1",decisionId:decision.id,
    evidenceIds:response.evidenceIds.map(id=>"J1."+id)
}]})});

test("new facts do not change the legacy discovery fingerprint",()=>{
    const {lineNumber,semanticShape,semanticShapeComplete,...oldFacts}=before;
    const expected="sha256:"+createHash("sha256").update(JSON.stringify(oldFacts)).digest("hex");
    assert.equal(methodFingerprint(before),expected);
});

test("unchanged implementation and line movement do not launch historical AI review",()=>{
    assert.equal(plan(before).jobs.length,0);
    assert.equal(plan({...before,lineNumber:99}).unchanged.length,1);
});

test("new undefined concern with no executable check is reviewed on change without detections",()=>{
    assert.equal(plan().jobs.length,1);
    assert.equal(job().baselineKind,"recorded-method-facts");
    assert.ok(job().evidence.some(f=>f.kind==="added"&&f.text.includes("paymentGateway.refund = 2")));
    assert.ok(job().evidence.some(f=>f.kind==="removed"&&f.text.includes("paymentGateway.refund = 1")));
});

test("old discoveries with only saved citations are reviewable without manufacturing prior facts",()=>{
    const legacy={...decision,semanticBaseline:null};
    const j=plan(after,[legacy]).jobs[0];
    assert.equal(j.baselineKind,"legacy-citations-only");
    assert.ok(j.evidence.some(f=>f.kind==="original-citation"));
    assert.ok(!j.evidence.some(f=>["added","removed"].includes(f.kind)));
    assert.equal(plan(before,[legacy]).jobs.length,0);
});

test("skip rejected, unresolved, deterministic, unrelated and unanchored decisions",()=>{
    const skip=[
        {...decision,status:"dismissed"}, {...decision,status:"unresolved"},
        {...decision,condition:{check:"annotation-presence",operator:"eq",expected:true}},
        {...decision,source:{...decision.source,file:"Other.java"}},
        {...decision,semanticBaseline:null,source:{...decision.source,patternId:"MUTABLE_IN_MEMORY_STATE"}}
    ];
    assert.equal(plan(after,skip).jobs.length,0);
    assert.equal(plan(null).unavailable.length,1);
    assert.equal(planSemanticReviews(output(),"/other",file).jobs.length,0);
});

test("return to original is unchanged and a revised requirement invalidates the snapshot key",()=>{
    assert.equal(plan(before).unchanged.length,1);
    const revised={...decision,requirement:"No refund or event may be issued twice"};
    assert.notEqual(semanticDecisionKey(decision),semanticDecisionKey(revised));
    assert.notEqual(job().snapshotKey,plan(after,[revised]).jobs[0].snapshotKey);
});

test("high-confidence grounded contradiction is advisory, not a deterministic violation",async()=>{
    const j=job();
    const result=await service({...conflict,evidenceIds:refs(j)}).review(j);
    assert.equal(result.status,"POTENTIAL_CONFLICT");
    assert.equal(result.evidence.length,2);
    assert.equal(result.decisionId,decision.id);
});

test("reject fabricated citations, low confidence, and claims without changed evidence",async()=>{
    const j=job(), [current,added]=refs(j);
    for (const bad of [
        {...conflict,evidenceIds:["C999",added]},
        {...conflict,confidence:"medium",evidenceIds:refs(j)},
        {...conflict,evidenceIds:[current]},
        {...conflict,evidenceIds:[added]},
        {...conflict,status:"VIOLATED",evidenceIds:refs(j)}
    ]) assert.equal((await service(bad).review(j)).status,"UNKNOWN");
});

test("partial legacy baseline can flag a possible current conflict using current facts",async()=>{
    const j=plan(after,[{...decision,semanticBaseline:null}]).jobs[0];
    const current=j.evidence.find(f=>f.kind==="current"&&f.text.includes("paymentGateway.refund = 2")).id;
    const result=await service({...conflict,evidenceIds:[current]}).review(j);
    assert.equal(result.status,"POTENTIAL_CONFLICT");
    assert.equal(result.baselineKind,"legacy-citations-only");
});

test("changed fingerprint without visible diff returns unknown without calling AI",async()=>{
    const j=plan({...before,bodyFingerprint:"different-but-redacted"}).jobs[0];
    assert.ok(!j.hasVisibleChange);
    const never=new SemanticReviewService({generate:async()=>{throw Error("should not run");}});
    assert.equal((await never.review(j)).status,"UNKNOWN");
});

test("no conflict observed is not a verified satisfied requirement",async()=>{
    const result=await service({status:"no-conflict-observed",confidence:"high",
        evidenceIds:[],explanation:"No contradiction observed",consequence:"none"}).review(job());
    assert.equal(result.status,"NO_CONFLICT_OBSERVED");
});

test("new method-level decisions capture baseline only for confirmed unmonitored intent",()=>{
    const q={discoveryOrigin:"ai-discovered",detection:{category:"reliability",filePath:file,symbol,
        patternId:"AI_DISCOVERED_CONCERN",evidence:{methodFingerprint:methodFingerprint(before)}},
        question:{question:"Can a refund happen twice?",considerationId:"discovery:duplicate-refund"}};
    const answer={label:"No",reason:"Never refund twice",consequence:"Duplicate refund",currentCodeImpact:"Unknown",
        intentConfirmed:true,condition:null};
    const builder=new DecisionBuilder();
    assert.deepEqual(builder.build(q,answer,"/project",source()).semanticBaseline,baseline);
    assert.equal(builder.build(q,{...answer,intentConfirmed:false},"/project",source()).semanticBaseline,null);
});

test("oversized generated explanations cannot create a historical warning",async()=>{
    const j=job();
    assert.equal((await service({...conflict,explanation:"x".repeat(301),evidenceIds:refs(j)}).review(j)).status,"UNKNOWN");
});

function pairedJobs() {
    const first=job();
    return [first,{...first,key:"second",snapshotKey:"second-snapshot",
        decision:{...first.decision,id:"DEC-second",category:"business-workflow",requirement:"Publish only after refund completes"}}];
}
function row(j,reviewId="J1",overrides={}) {
    return {...conflict,reviewId,decisionId:j.decision.id,
        evidenceIds:refs(j).map(id=>reviewId+"."+id),...overrides};
}
const batchProvider=rows=>new SemanticReviewService({generate:async()=>({results:rows})});

test("batch requests keep all categories and exact review-local citations",async()=>{
    const jobs=pairedJobs();
    const reviewer=new SemanticReviewService({generate:async(prompt,schema)=>{
        const input=JSON.parse(prompt.split("INPUT:\n")[1]);
        assert.equal(input.reviews.length,2);
        assert.equal(input.reviews[1].category,"business-workflow");
        assert.ok(Object.keys(input.reviews[0].facts).every(id=>id.startsWith("J1.")));
        assert.ok(Object.keys(input.reviews[1].facts).every(id=>id.startsWith("J2.")));
        assert.deepEqual(schema.properties.results.items.properties.reviewId.enum,["J1","J2"]);
        assert.equal(schema.properties.results.minItems,2);
        // Model result order is immaterial.
        return {results:[row(jobs[1],"J2"),row(jobs[0],"J1")]};
    }});
    const results=await reviewer.reviewBatch(jobs);
    assert.deepEqual(results.map(item=>item.result.status),["POTENTIAL_CONFLICT","POTENTIAL_CONFLICT"]);
    assert.deepEqual(results.map(item=>item.result.category),["new-category","business-workflow"]);
});
test("cross-review citations cannot produce warnings even if original fact IDs overlap",async()=>{
    const jobs=pairedJobs();
    const wrong=row(jobs[1],"J2",{evidenceIds:row(jobs[0]).evidenceIds});
    const results=await batchProvider([row(jobs[0]),wrong]).reviewBatch(jobs);
    assert.equal(results[0].result.status,"POTENTIAL_CONFLICT");
    assert.equal(results[1].result,undefined);
    assert.match(results[1].failure,/outside this review/);
});
test("omitted and duplicate results remain incomplete and valid rows can proceed",async()=>{
    const jobs=pairedJobs();
    const missing=await batchProvider([row(jobs[0])]).reviewBatch(jobs);
    assert.equal(missing[0].result.status,"POTENTIAL_CONFLICT");
    assert.equal(missing[1].result,undefined);
    assert.match(missing[1].failure,/Missing/);
    const duplicates=await batchProvider([row(jobs[0]),row(jobs[0]),row(jobs[1],"J2")]).reviewBatch(jobs);
    assert.match(duplicates[0].failure,/Duplicate/);
    assert.equal(duplicates[1].result.status,"POTENTIAL_CONFLICT");
});
test("wrong decision ID, malformed batch and unexpected review ID fail closed",async()=>{
    const jobs=pairedJobs();
    const wrong=await batchProvider([row(jobs[0],"J1",{decisionId:jobs[1].decision.id}),row(jobs[1],"J2")]).reviewBatch(jobs);
    assert.match(wrong[0].failure,/wrong decision ID/);
    const unexpected=await batchProvider([row(jobs[0]),row(jobs[1],"J3")]).reviewBatch(jobs);
    assert.ok(unexpected.every(item=>!item.result));
    const missing=await new SemanticReviewService({generate:async()=>({foo:[]})}).reviewBatch(jobs);
    assert.ok(missing.every(item=>!item.result));
});
test("same remembered decision with two changed targets has independent review identities",async()=>{
    const [first,second]=pairedJobs();
    second.decision=first.decision;
    const result=await batchProvider([row(first,"J1"),row(second,"J2")]).reviewBatch([first,second]);
    assert.equal(result.length,2);
    assert.equal(result[0].result.decisionId,result[1].result.decisionId);
    assert.notEqual(result[0].job.key,result[1].job.key);
});
test("batch partition handles every job, max two per request, oversized input sent alone",()=>{
    const queue=Array.from({length:7},(_,i)=>({...job(),key:String(i)}));
    const batches=partitionSemanticReviews(queue);
    assert.deepEqual(batches.flat().map(j=>j.key),queue.map(j=>j.key));
    assert.ok(batches.every(b=>b.length<=2));
    const huge={...job(),evidence:[{id:"C1",kind:"current",text:"x".repeat(12000)}]};
    assert.deepEqual(partitionSemanticReviews([job(),huge,job()]).map(b=>b.length),[1,1,1]);
});
test("unmodified evidence in a mixed batch is locally unknown; its slot is not sent",async()=>{
    const jobs=pairedJobs();
    jobs[0].hasVisibleChange=false;
    const reviewer=new SemanticReviewService({generate:async(prompt)=>{
        const input=JSON.parse(prompt.split("INPUT:\n")[1]);
        assert.deepEqual(input.reviews.map(r=>r.reviewId),["J2"]);
        return {results:[row(jobs[1],"J2")]};
    }});
    const outcomes=await reviewer.reviewBatch(jobs);
    assert.equal(outcomes[0].result.status,"UNKNOWN");
    assert.equal(outcomes[1].result.status,"POTENTIAL_CONFLICT");
});

async function collect(iterable) {
    const values=[];
    for await(const value of iterable) values.push(value);
    return values;
}
test("recovery yields good batch result before retrying only the invalid row",async()=>{
    const jobs=pairedJobs();
    let calls=0;
    const reviewer=new SemanticReviewService({generate:async(prompt,schema)=>{
        calls++;
        const input=JSON.parse(prompt.split("INPUT:\n")[1]);
        if(calls===1) {
            return {results:[row(jobs[0],"J1",{evidenceIds:refs(jobs[0])}),row(jobs[1],"J2")]};
        }
        assert.equal(input.reviews.length,1);
        assert.equal(input.reviews[0].decisionId,jobs[0].decision.id);
        assert.ok(Object.keys(input.reviews[0].facts).includes(refs(jobs[0])[0]));
        assert.ok(!Object.keys(input.reviews[0].facts).some(id=>id.startsWith("J1.")));
        assert.deepEqual(schema.properties.results.items.properties.decisionId.enum,[jobs[0].decision.id]);
        assert.ok(schema.properties.results.items.properties.evidenceIds.items.enum.includes(refs(jobs[0])[0]));
        return {results:[row(jobs[0],"J1",{evidenceIds:refs(jobs[0])})]};
    }});
    const iterator=reviewer.reviewWithRecovery(jobs);
    const good=await iterator.next();
    assert.equal(good.value.job,jobs[1]);
    assert.equal(good.value.result.status,"POTENTIAL_CONFLICT");
    assert.equal(calls,1);
    const recovered=await iterator.next();
    assert.equal(recovered.value.job,jobs[0]);
    assert.equal(recovered.value.result.status,"POTENTIAL_CONFLICT");
    assert.equal(calls,2);
    assert.equal((await iterator.next()).done,true);
});
test("isolated retry with invented citation still fails and is not retried again",async()=>{
    const j=job();
    let calls=0;
    const reviewer=new SemanticReviewService({generate:async()=>{
        calls++;
        return {results:[row(j,"J1",{evidenceIds:["C999"]})]};
    }});
    const [result]=await collect(reviewer.reviewWithRecovery([j]));
    assert.equal(calls,2);
    assert.equal(result.result,undefined);
    assert.match(result.failure,/outside this review/);
});
test("valid insufficient-evidence response is not retried",async()=>{
    const j=job();
    let calls=0;
    const reviewer=new SemanticReviewService({generate:async()=>{
        calls++;
        return {results:[row(j,"J1",{status:"insufficient-evidence",confidence:"low",evidenceIds:[]})]};
    }});
    const [result]=await collect(reviewer.reviewWithRecovery([j]));
    // The review itself plus one request for follow-up questions; the review is not repeated.
    assert.equal(calls,2);
    assert.equal(result.result.status,"UNKNOWN");
});
test("stale job is not retried",async()=>{
    const j=job();
    let calls=0;
    const reviewer=new SemanticReviewService({generate:async()=>{calls++;return {results:[]};}});
    const [result]=await collect(reviewer.reviewWithRecovery([j],async()=>false));
    assert.equal(calls,1);
    assert.match(result.failure,/superseded/);
});
test("malformed JSON is isolated once; provider outage is deferred",async()=>{
    const j=job();
    let calls=0;
    const malformed=new SemanticReviewService({generate:async()=>{
        if(++calls===1) throw new SyntaxError("Unterminated string");
        return {results:[row(j,"J1",{evidenceIds:refs(j)})]};
    }});
    const [recovered]=await collect(malformed.reviewWithRecovery([j]));
    assert.equal(calls,2);
    assert.equal(recovered.result.status,"POTENTIAL_CONFLICT");
    calls=0;
    const stopped=new SemanticReviewService({generate:async()=>{calls++;throw new Error("Connection refused");}});
    const [failed]=await collect(stopped.reviewWithRecovery([j]));
    assert.equal(calls,1);
    assert.match(failed.failure,/Provider unavailable/);
});

test("negative verdict overlooking a named repeated operation triggers isolated reevaluation",async()=>{
    const j=job();
    j.decision={...j.decision,requirement:"Each request must invoke paymentGateway.refund at most once."};
    const firstCall=j.evidence.find(f=>f.kind==="current"&&f.text.includes("Lexical call 1: paymentGateway.refund"));
    const count=j.evidence.find(f=>f.kind==="current"&&f.text.includes("paymentGateway.refund = 2"));
    const delta=j.evidence.find(f=>f.kind==="added"&&f.text.includes("paymentGateway.refund = 2"));
    const changed=j.evidence.find(f=>f.kind==="delta"&&f.text.includes("Call count changed: paymentGateway.refund 1 → 2"));
    let calls=0;
    const reasons=[];
    const reviewer=new SemanticReviewService({generate:async(prompt)=>{
        calls++;
        const input=JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
        if(calls===1) {
            assert.deepEqual(input.focusEvidenceIds,["J1."+count.id,"J1."+changed.id]);
            assert.equal(Object.keys(input.facts)[0],"J1."+count.id);
            assert.ok(input.facts["J1."+firstCall.id],"Original facts remain available");
            return {results:[row(j,"J1",{status:"no-conflict-observed",
                explanation:"Each request invokes paymentGateway.refund at most once.",
                evidenceIds:["J1."+firstCall.id]})]};
        }
        assert.deepEqual(input.focusEvidenceIds,[count.id,changed.id]);
        return {results:[row(j,"J1",{evidenceIds:[count.id,delta.id]})]};
    }});
    const [result]=await collect(reviewer.reviewWithRecovery([j],async()=>true,(_job,reason)=>reasons.push(reason)));
    assert.equal(calls,2);
    assert.match(reasons[0],/omitted relevant repeated-operation count evidence/);
    assert.equal(result.result.status,"POTENTIAL_CONFLICT");
});
test("repeated call evidence alone does not prove a runtime conflict",async()=>{
    const j=job();
    j.decision={...j.decision,requirement:"Multiple invocations of paymentGateway.refund are permitted."};
    const count=j.evidence.find(f=>f.kind==="current"&&f.text.includes("paymentGateway.refund = 2"));
    const result=await batchProvider([row(j,"J1",{status:"no-conflict-observed",
        explanation:"The two lexical call sites are compatible with the confirmed intent.",
        evidenceIds:["J1."+count.id]})]).reviewBatch([j]);
    assert.equal(result[0].result.status,"NO_CONFLICT_OBSERVED");
});
test("unrelated or partial operation names do not mandate count citations",async()=>{
    const j=job();
    j.decision={...j.decision,requirement:"Only invoke paymentGateway.refundOther once."};
    const reviewer=new SemanticReviewService({generate:async(prompt)=>{
        const input=JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
        assert.equal(input.focusEvidenceIds,undefined);
        return {results:[row(j,"J1",{status:"insufficient-evidence",confidence:"low",evidenceIds:[]})]};
    }});
    const results=await reviewer.reviewBatch([j]);
    assert.equal(results[0].result.status,"UNKNOWN");
});

test("approval review rejects unrelated copied example despite valid C/R citations",async()=>{
    const original={...before,calls:["paymentGateway.refund"],bodyFingerprint:"approval-before",
        semanticShape:["BlockStmt","  IfStmt","    UnaryExpr: !","      NameExpr","        SimpleName: approved",
            "    ReturnStmt","  ExpressionStmt","    MethodCallExpr","      NameExpr","        SimpleName: paymentGateway","      SimpleName: refund"]};
    const remembered={...decision,requirement:"paymentGateway.refund must only execute for approved orders.",
        source:{...decision.source,fingerprint:methodFingerprint(original)},
        semanticBaseline:captureSemanticBaseline(source(original),file,symbol)};
    const changed={...original,bodyFingerprint:"approval-after",
        semanticShape:["BlockStmt","  ExpressionStmt","    MethodCallExpr","      NameExpr","        SimpleName: paymentGateway","      SimpleName: refund"]};
    const [j]=plan(changed,[remembered]).jobs;
    const count=j.evidence.find(f=>f.kind==="current"&&f.text.includes("paymentGateway.refund = 1"));
    const removed=j.evidence.find(f=>f.kind==="removed"&&f.text.includes("after-early-exit"));
    const current=j.evidence.find(f=>f.kind==="current"&&f.text.includes("no enclosing context observed"));
    const delta=j.evidence.find(f=>f.kind==="delta"&&f.text.includes("Call context changed: paymentGateway.refund"));
    assert.ok(count&&removed&&current&&delta);
    let calls=0;
    const reasons=[];
    const reviewer=new SemanticReviewService({generate:async(prompt)=>{
        calls++;
        const input=JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
        const instructions=prompt.split("INPUT:\n")[0];
        assert.ok(!instructions.includes("The owner filter may have been removed."));
        assert.ok(!instructions.includes("Other owners' records could appear."));
        if(calls===1){
            assert.ok(input.focusEvidenceIds.includes("J1."+delta.id));
            return {results:[{...conflict,reviewId:"J1",decisionId:j.decision.id,
                explanation:"The owner filter may have been removed.",consequence:"Other owners' records could appear.",
                evidenceIds:["J1."+count.id,"J1."+removed.id]}]};
        }
        assert.ok(input.focusEvidenceIds.includes(delta.id));
        return {results:[{...conflict,reviewId:"J1",decisionId:j.decision.id,
            explanation:"paymentGateway.refund no longer follows the approval-related early exit.",
            consequence:"Unapproved orders could receive refunds.",evidenceIds:[current.id,delta.id]}]};
    }});
    const [outcome]=await collect(reviewer.reviewWithRecovery([j],async()=>true,(_job,reason)=>reasons.push(reason)));
    assert.equal(calls,2);
    assert.match(reasons[0],/does not identify a cited operation/);
    assert.equal(outcome.result.status,"POTENTIAL_CONFLICT");
    assert.ok(outcome.result.evidence.some(f=>f.kind==="delta"));
});
