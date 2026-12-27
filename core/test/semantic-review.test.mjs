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

test("real run: a dropped 24-hour check is about the 24-hour decision, not about every decision on the method", async () => {
    const { outsideTheChange } = await import("../dist/semantic/SemanticEvidence.js"), { changeSubject, concern } = await import("../dist/semantic/DeltaFacts.js");
    /** cancel(): return when cancelled, mark, save, refund with 24 hours or more. */
    const facts = ({ mark = true, hours = true, guard = true, first = "save" } = {}) => {
        const calls = [...(guard ? ["appointment.isCancelled"] : []), ...(mark ? ["appointment.setCancelled"] : []), ...(first === "save" ? ["appointments.save"] : []), ...(hours ? ["appointment.getHoursUntilStart"] : []), "payments.refund", ...(first === "save" ? [] : ["appointments.save"])];
        const open = guard ? "!`appointment.isCancelled()`" : "true";
        return [...(guard ? ["Business: Guard: appointment.isCancelled()"] : []), ...(hours ? ["Business: Guard: appointment.getHoursUntilStart() >= FREE_HOURS", "Constant used: FREE_HOURS = 24"] : []),
            ...calls.flatMap((call, i) => [`Lexical call ${i + 1}: ${call}`, `Call occurrences: ${call} = 1`, `Reach condition: ${call} · ${call === "appointment.isCancelled" ? "true" : open + (hours && call === "payments.refund" ? " && !`appointment.getHoursUntilStart() < FREE_HOURS`" : "")}`]),
            "Business fact coverage: complete bounded lexical extraction", "Call context coverage: complete bounded lexical shape", "Boolean logic coverage: complete"];
    };
    const decisions = { guard: ["CancellationDesk#cancel must check if the appointment is already cancelled with `appointment.isCancelled()` before proceeding. Reason: Prevents duplicate cancellations and potential refund issues.", "demo.Appointment#cancelled"],
        hours: ["CancellationDesk#cancel must issue a refund if appointment.getHoursUntilStart() is 24 or more. Reason: Fair refunds.", "demo.Appointment#hoursUntilStart"],
        order: ["CancellationDesk#cancel must save the appointment before calling payments.refund. Reason: Maintains accurate records."],
        mark: ['CancellationDesk#cancel must keep the condition "true"; with appointment.isCancelled() = false, appointment.getHoursUntilStart() = 24 it calls appointment.setCancelled(true), then appointments.save(appointment). Reason: Recorded first.', "demo.Appointment#cancelled"],
        never: ["CancellationDesk#cancel must never call payments.refund twice for one appointment"], words: ["Late cancellations cost the customer the full price"] };
    const skipped = (after, names = Object.keys(decisions)) => {
        const jobs = names.map(id => ({ decision: { id, requirement: decisions[id][0], reason: "", ...(decisions[id][1] ? { dataKeys: [decisions[id][1]] } : {}), source: { file: "CancellationDesk.java", symbol: "demo.CancellationDesk#cancel(Appointment)" } }, versions: { before: { facts: facts() }, after: { facts: after } } }));
        return Object.fromEntries([...outsideTheChange(jobs)].map(([job, about]) => [job.decision.id, about.decision.id]));
    };
    assert.deepEqual(skipped(facts({ hours: false })), { guard: "hours", order: "hours", mark: "hours" });
    // Without a decision the change is about, every decision is reviewed.
    assert.deepEqual(skipped(facts({ hours: false }), ["guard", "order", "mark"]), {});
    // Two changes at once: only the order, which neither of them touches, is left out.
    assert.deepEqual(skipped(facts({ hours: false, guard: false })), { order: "guard" });
    // Another order of the same calls as well: the rule about the order is reviewed too.
    assert.deepEqual(skipped(facts({ hours: false, first: "refund" })), { guard: "hours", mark: "hours" });
    const { names } = changeSubject(facts(), facts({ mark: false }));
    assert.deepEqual([...names], ["setCancelled"]);
    assert.deepEqual(["guard", "hours", "order"].map(id => concern({ requirement: decisions[id][0], reason: "", dataKeys: decisions[id].slice(1) }, names)), [5, 0, 0]);
});

test("a changed decision: the model proposes intents that fit the code, and the selected one replaces the decision", async () => {
    const { proposeIntents, changedDecision } = await import("../dist/discovery/ChangedIntent.js"), symbol = "demo.CancellationDesk#cancel(Appointment)";
    const requirement = "CancellationDesk#cancel must call payments.refund only if appointment.getHoursUntilStart() >= FREE_HOURS. Reason: Fair refunds.";
    const guard = ["Business: Guard: appointment.getHoursUntilStart() >= FREE_HOURS", "Call occurrences: appointment.getHoursUntilStart = 1"], call = "Call occurrences: payments.refund = 1";
    const job = { decision: { id: "DEC-1", category: "refunds", considerationId: "discovery:logic-refund", requirement, reason: requirement, dataKeys: ["demo.Appointment#hoursUntilStart"], source: { file: "CancellationDesk.java", symbol } }, versions: { before: { facts: [...guard, call] }, after: { facts: [call, "Reach condition: payments.refund · !`appointment.isCancelled()`"] } } };
    const result = { headline: 'no longer checks "appointment.getHoursUntilStart() >= FREE_HOURS"', explanation: "The condition is gone." }, code = "class CancellationDesk { void cancel(Appointment appointment) { if (appointment.isCancelled()) return; payments.refund(appointment); } }";
    const intent = (label, rule, reason) => ({ label, rule, reason, ifBroken: "Customers lose money." }), always = "CancellationDesk#cancel must call payments.refund for every appointment", whole = always + ", when appointment.isCancelled() is false";
    const prompts = [], replies = [
        [intent("Late ones pay.", "CancellationDesk#cancel must refund if appointment.getHoursUntilStart() is large", "The slot stays empty."), intent("Other method.", "Desk must refund", "x y"), intent("Quick refunds", always, "Every customer gets the money immediately"), intent("Invented.", "CancellationDesk#cancel must call payments.refundAll for every appointment", "Customers are happy")],
        [intent("Because customers should not lose money.", always + ".", "Customers never pay for nothing."), intent("Only until the new policy is ready", always, "Staff need no exceptions during the change")]
    ];
    const intents = await proposeIntents({ generate: async prompt => { prompts.push(prompt); return { intents: replies[prompts.length - 1] }; } }, job, result, [code], []);
    assert.equal(prompts.length, 2);
    for (const why of ["getHoursUntilStart, which the code no longer checks", 'start with "CancellationDesk#cancel must"', "refundAll is not in the code", '"Quick" is not in the code']) assert.ok(prompts[1].includes(why), why);
    assert.deepEqual(intents.map(item => [item.rule, item.reason]), [[whole, "Customers never pay for nothing."], [whole, "Staff need no exceptions during the change."]]);

    assert.deepEqual(intents.map(item => item.label), ["Customers should not lose money", "Only until the new policy is ready"]);
    const method = { symbol, methodName: "cancel", hasBody: true, lineNumber: 1, annotations: [], unresolvedAnnotations: [], calls: ["payments.refund"], dataAccesses: [] };
    const next = changedDecision(job, result, intents[0], { detections: [], sourceFacts: { filePath: "/p/CancellationDesk.java", methods: [method] } }, "/p");
    assert.deepEqual([next.status, next.requirement, next.dataKeys, next.source.file, next.condition], ["accepted", whole + ". Reason: Customers never pay for nothing.", undefined, "CancellationDesk.java", null]);
    assert.match(next.considerationId, /^discovery:logic-refund-[0-9a-f]{6}$/);
    assert.ok(next.semanticBaseline.facts.some(fact => fact.includes("payments.refund")) && next.evidence.some(item => item.includes("Replaces DEC-1")));

    // Real run, step 6: the old rule "for every appointment", and a refund rule in place of a return rule.
    const back = "CancellationDesk#cancel must return immediately if appointment.isCancelled() is true, so that duplicate cancellations and potential double refunds are prevented.";
    const refunds = "CancellationDesk#cancel must call payments.refund(appointment) if appointment.getHoursUntilStart() >= FREE_HOURS, so that refunds follow the policy.", asked = [];
    const offered = [intent("Prevent duplicate cancellations", "CancellationDesk#cancel must return immediately if appointment.isCancelled() is true, for every appointment", "Duplicate cancellations are prevented"),
        intent("Refund only if not cancelled", "CancellationDesk#cancel must call payments.refund(appointment) only if appointment.isCancelled() is false, regardless of appointment.getHoursUntilStart()", "Refunds are issued only when the appointment is not already cancelled")];
    const propose = (requirement, others) => proposeIntents({ generate: async prompt => { asked.push(prompt); return { intents: offered }; } }, { ...job, decision: { ...job.decision, requirement } }, result, [code], others);
    assert.deepEqual(await propose(back, [refunds]), []);
    for (const why of ["it repeats the earlier decision", "it belongs to another decision"]) assert.ok(asked[1].includes(why), why);
    // Real run: saved for code that refunds everyone, although it still asks for the 24 hours and gives up the check that is there.
    offered.splice(0, 2, intent("Refund within the time frame", "CancellationDesk#cancel must call payments.refund(appointment) only if appointment.getHoursUntilStart() >= FREE_HOURS, regardless of appointment.isCancelled()", "Refunds follow a time frame"),
        intent("Everybody gets the money back", "CancellationDesk#cancel must call payments.refund(appointment) for every appointment, regardless of appointment.isCancelled()", "Nobody has to ask"),
        intent("Refund only if not cancelled", offered[1].rule, offered[1].reason));
    asked.length = 0;
    await propose(refunds, [back]);
    for (const why of ["getHoursUntilStart, which the code no longer checks|isCancelled, which the code still checks", "does not care about isCancelled"]) assert.match(asked[1], new RegExp(why));
    // For the refund rule itself the last one is a real choice.
    assert.deepEqual((await propose(refunds, [back])).map(item => item.label), ["Refund only if not cancelled"]);

    // The order counts, not that nothing may stand in between.
    const { orderOnly } = await import("../dist/discovery/AnswerCheck.js");
    assert.equal(orderOnly("Desk#cancel must call a.save immediately after b.set(true) and must return immediately if done"), "Desk#cancel must call a.save after b.set(true) and must return immediately if done");

    // Nothing usable: nothing is offered, so nothing can be saved.
    assert.deepEqual(await proposeIntents({ generate: async () => ({ intents: replies[0] }) }, job, result, [code], []), []);
});

test("real run, step 6: the consequence in the warning is a whole sentence", async () => {
    const { wholeSentence } = await import("../dist/semantic/SemanticReviewService.js"), saved = "Customers get money back that the policy does not grant.";
    assert.equal(wholeSentence("issued even if appointment.getHoursUntilStart() < FREE_HOURS, which contradicts the business policy.", saved), saved);
    assert.equal(wholeSentence("refunds are paid too late.", saved), "Refunds are paid too late.");
    assert.equal(wholeSentence("payments.refund runs twice.", saved), "payments.refund runs twice.");
});

test("real run: rules saved after step 3 of the demo, with links to more than they speak of", async () => {
    const { outsideTheChange, linkedOnly } = await import("../dist/semantic/SemanticEvidence.js"), open = "!`appointment.isCancelled()`", hour = "appointment.getHoursUntilStart() >= FREE_HOURS";
    /** The same method with the calls inside "if (!cancelled)" or after "if (cancelled) return". */
    const facts = (nested, { mark = true, hours = true } = {}) => {
        const [guard, around, inside] = nested ? ["!appointment.isCancelled()", "if-then(cond: !appointment.isCancelled())", " [inside if !appointment.isCancelled()]"] : ["appointment.isCancelled()", "after-early-exit(cond: appointment.isCancelled())", ""];
        return ["Business: Guard: " + guard, ...(nested ? [] : ["Business: Return: void [inside if appointment.isCancelled()]"]), ...(hours ? [`Business: Guard: ${hour}${inside}`, "Constant used: FREE_HOURS = 24"] : []),
            ...["appointment.isCancelled", ...(mark ? ["appointment.setCancelled"] : []), "appointments.save", ...(hours ? ["appointment.getHoursUntilStart"] : []), "payments.refund"].flatMap((call, i) => [`Lexical call ${i + 1}: ${call}`, `Call occurrences: ${call} = 1`,
                ...(i ? [`Call context: ${call} · ${around}`] : []), `Reach condition: ${call} · ${i ? open + (hours && call === "payments.refund" ? " && !`appointment.getHoursUntilStart() < FREE_HOURS`" : "") : "true"}`]),
            "Business fact coverage: complete bounded lexical extraction", "Call context coverage: complete bounded lexical shape", "Boolean logic coverage: complete"];
    };
    const cancelled = ["demo.Appointment#cancelled"], desk = "demo.CancellationDesk#cancel(Appointment)", job = (id, requirement, dataKeys, linked, versions) => ({ decision: { id, requirement, reason: requirement, dataKeys, source: { file: linked ? "ReminderJob.java" : "CancellationDesk.java", symbol: linked ? "demo.ReminderJob#remind(List)" : desk } }, versions,
        ...(linked ? { relatedContext: { changedFile: "CancellationDesk.java", changedSymbol: desk, anchorFile: "ReminderJob.java", relationship: "Candidate shared data property demo.Appointment#cancelled (runtime identity unverified)" } } : {}) });
    const jobs = after => { const versions = { before: { facts: facts(true) }, after: { facts: after } }; return [
        job("mark", "CancellationDesk#cancel must call appointment.setCancelled(true) before appointments.save(appointment), so that the status is stored.", cancelled, false, versions),
        job("refund", "CancellationDesk#cancel must call payments.refund(appointment) if appointment.getHoursUntilStart() >= FREE_HOURS, so that refunds follow the cancellation policy.", ["demo.Appointment#hoursUntilStart", ...cancelled], false, versions),
        job("guard", "CancellationDesk#cancel must return immediately if appointment.isCancelled() is true, so that nobody is refunded twice.", cancelled, false, versions),
        job("skip", "ReminderJob#remind must continue if appointment.isCancelled() == true. Reason: Saves resources.", cancelled, true, versions),
        job("tomorrow", "ReminderJob#remind must send reminders only for appointments in the 'tomorrow' list to ensure they are timely. Reason: Users receive reminders just before their appointments, improving attendance.", cancelled, true, versions)]; };
    const skipped = after => Object.fromEntries([...outsideTheChange(jobs(after))].map(([item, about]) => [item.decision.id, about.decision.id]));
    // Step 4: setCancelled is gone. The guard and the job that skips cancelled appointments depend on it, the other two do not.
    assert.deepEqual(skipped(facts(false, { mark: false })), { refund: "mark", tomorrow: "mark" });
    assert.deepEqual(jobs(facts(false, { mark: false })).map(linkedOnly), [undefined, undefined, undefined, undefined, cancelled[0]]);
    // Step 6: the hours are gone.
    assert.deepEqual(Object.keys(skipped(facts(false, { hours: false }))).sort(), ["guard", "mark", "skip", "tomorrow"]);
    // The guard itself is gone: nothing about cancelled appointments is left out.
    const open6 = facts(false).filter(fact => !/^Business: (?:Guard: appointment.isCancelled|Return)|: appointment.isCancelled/.test(fact)).map(fact => fact.replace(open + " && ", "").replace(open, "true"));
    for (const id of ["guard", "skip"]) assert.equal(skipped(open6)[id], undefined, id);
    // Step 3 and step 5: the other way of writing it is no change, and the headline of step 6 does not mention it.
    const { changeSubject } = await import("../dist/semantic/DeltaFacts.js"), { expressionChange } = await import("../dist/discovery/MethodProbe.js"), { decidedAlready } = await import("../dist/discovery/AnswerCheck.js");
    assert.equal(changeSubject(facts(true), facts(false)).unchanged, true);
    assert.equal(changeSubject(facts(false, { mark: false }), facts(false)).unchanged, false);
    assert.equal(changeSubject(facts(false), facts(false).map(fact => fact.replace(open, "`appointment.isCancelled()`").replace("Guard: appointment.isC", "Guard: !appointment.isC"))).unchanged, false);
    assert.equal(expressionChange(facts(true), facts(false, { hours: false })), `Condition removed: ${hour}`);
    // Another argument is a change, also when everything else is the same.
    const paid = amount => [...facts(false), `Business: Invocation: payments.refund(${amount})`];
    assert.deepEqual([...changeSubject(paid("appointment, FULL"), paid("appointment, HALF")).names], ["refund"]);
    assert.equal(changeSubject(paid("appointment, FULL"), paid("appointment, HALF")).unchanged, false);
    // The same rule without its purpose is decided already.
    const rule = "CancellationDesk#cancel must call appointment.setCancelled(true) before appointments.save(appointment)";
    assert.ok(decidedAlready(rule + ". Reason: Data stays consistent.", [rule + ", so that the appointment is stored with the status that customers and the reminder job see."]));
    // A rule that speaks of the property in words is not silent about it.
    const words = jobs(facts(false, { mark: false }))[4]; words.decision.requirement = "ReminderJob#remind must send reminders only for visits that are not cancelled"; words.decision.reason = "x";
    assert.equal(linkedOnly(words), undefined);
});

test("two rules on the same object are two changes, and a caller's rule that names neither is left out", async () => {
    const { newParts } = await import("../dist/semantic/DeltaFacts.js"), { outsideTheChange } = await import("../dist/semantic/SemanticEvidence.js");
    const facts = (...guards) => [...guards.map(guard => "Business: Guard: " + guard), ...["report.getFood", "report.getCondition", "awards.add"].map(call => `Call occurrences: ${call} = ${guards.length}`), "Business fact coverage: partial; missing facts are not absence"];
    const before = facts("report.getFood() > 0"), after = facts("report.getFood() > earlier.getFood()", '!earlier.getCondition().equals("dirty") && report.getCondition().equals("dirty")');
    const rule = "Rules#awards must reward food only if report.getFood() > 0", { open, decided } = newParts(before, after, [{ requirement: rule, reason: rule }]);
    assert.ok(open.has("getCondition") && !open.has("getFood") && decided.has("getFood"));
    const job = (id, requirement, method) => ({ decision: { id, requirement, reason: requirement, source: { file: "A.java", symbol: method } }, evidence: [], versions: { before: { facts: before }, after: { facts: after } },
        ...(method === "demo.Rules#awards()" ? {} : { relatedContext: { changedFile: "A.java", changedSymbol: "demo.Rules#awards()", anchorFile: "A.java", relationship: "calls" } }) });
    const own = job("own", rule, "demo.Rules#awards()"), skipped = text => { const other = job("other", text, "demo.Consumer#process()"); return outsideTheChange([own, other]).has(other); };
    assert.equal(skipped("Consumer#process must call writer.update(user) only if writer.write(user) returns true"), true);
    assert.equal(skipped("Consumer#process must call writer.update(user) only if there is food"), false);
    assert.equal(outsideTheChange([job("other", "Consumer#process must call writer.update(user) only if writer.write(user) returns true", "demo.Consumer#process()")]).size, 0);
});

test("real run: rules about other awards than the one that changed", async () => {
    const { changeSubject, statementKept } = await import("../dist/semantic/DeltaFacts.js"), { outsideTheChange } = await import("../dist/semantic/SemanticEvidence.js"), { expressionChange } = await import("../dist/discovery/MethodProbe.js"), { madeFromOther } = await import("../dist/discovery/AnswerCheck.js"), { changeHeadline } = await import("../dist/discovery/SpecificQuestions.js");
    const block = (guard, name) => [`Business: Guard: ${guard}`, `Business: Invocation: awards.add(ActionType.${name}) [inside if ${guard}]`], out = 'earlier.getCondition().equals("out of order") && report.getCondition().equals("good")', dirty = '!earlier.getCondition().equals("dirty") && report.getCondition().equals("dirty")';
    const facts = (food, more = [], end = ["Business: Invocation: awards.add(ActionType.FRIDGE_REPORT)"], repaired = out) => { const lines = [...block(food, "FRIDGE_FILLED"), ...block(repaired, "FRIDGE_REPAIRED"), ...more, ...end, "Business: Return: awards"], count = name => lines.filter(line => line.includes("Invocation") && line.includes(name) || line.includes("Guard") && line.includes(name)).length;
        return [...lines, ...["report.getFood", "earlier.getFood", "report.getCondition", "earlier.getCondition", "awards.add"].filter(count).map(call => `Call occurrences: ${call} = ${count(call)}`), "Business fact coverage: complete bounded lexical extraction"]; };
    const before = facts("report.getFood() > 0"), after = facts("report.getFood() > earlier.getFood()", block(dirty, "FRIDGE_REPORTED_DIRTY"));
    const rules = { report: "Rules#awards must always add ActionType.FRIDGE_REPORT at the end. Reason: Every report gets a base reward, ensuring acknowledgment.", repaired: "Rules#awards must reward ActionType.FRIDGE_REPAIRED only if earlier.getCondition().equals('out of order') and report.getCondition().equals('good'). Reason: Maintenance efforts are acknowledged and incentivized.",
        filled: "Rules#awards must call awards.add(ActionType.FRIDGE_FILLED) only if report.getFood() > 0. Reason: Full fridges help people.", id: "Consumer#process must generate the award ID using the user ID, fridge ID, and epoch timestamp to ensure uniqueness. Reason: Tracking and auditing awards require a unique identifier." };
    const kept = (rule, now) => statementKept({ requirement: rules[rule], reason: rules[rule] }, changeSubject(before, now), before, now);
    assert.deepEqual(["report", "repaired", "filled"].map(rule => kept(rule, after)), [true, true, false]);
    const report = "Business: Invocation: awards.add(ActionType.FRIDGE_REPORT)";
    for (const now of [facts("report.getFood() > 0", [], []), facts("report.getFood() > 0", [], [report + " [inside if report.isNew()]"]), facts("report.getFood() > 0", [], [report, ...block(dirty, "FRIDGE_FILLED")]),
        facts("report.getFood() > 0", [`Business: Guard: ${dirty}`, `Business: Return: awards [inside if ${dirty}]`]), facts("report.getFood() > 0", ["Business: Invocation: awards.clear()"])]) assert.equal(kept("report", now), false);
    assert.equal(kept("repaired", facts("report.getFood() > 0", [], [report], 'earlier.getCondition().equals("out of order")')), false);
    const job = (id, now = after) => ({ decision: { id, requirement: rules[id], reason: rules[id], source: { file: "A.java", symbol: id === "id" ? "demo.Consumer#process()" : "demo.Rules#awards()" } }, evidence: [], versions: { before: { facts: before }, after: { facts: now } }, ...(id === "id" ? { relatedContext: { changedFile: "A.java", changedSymbol: "demo.Rules#awards()", anchorFile: "A.java", relationship: "calls" } } : {}) });
    assert.deepEqual([...outsideTheChange(Object.keys(rules).map(id => job(id)))].map(([item, about]) => [item.decision.id, about.decision.id]), [["report", "filled"], ["repaired", "filled"], ["id", "filled"]]);
    // Without a decision about the change, a rule of the same method with unchanged statements is left out, a caller's rule is not.
    assert.deepEqual([...outsideTheChange([job("report"), job("id")]).keys()].map(item => item.decision.id), ["report"]);
    assert.equal(expressionChange(before, after), "Expression changed: checks report.getFood() > 0 → report.getFood() > earlier.getFood()");
    assert.equal(changeHeadline(["Boolean value changed: if condition: `report.getFood() > 0` → `report.getFood() > earlier.getFood()` | unknown && unknown"]), 'decides with "report.getFood() > earlier.getFood()" instead of "report.getFood() > 0"');
    // The rule qwen offered for the award ID is not what the code does.
    const code = 'String userId = report.getUserId(); String awardId = "AWARD#" + report.getFridgeId() + "#TS#" + report.getEpochTimestamp();';
    assert.match(madeFromOther(rules.id, code), /^awardId is not made from user ID/);
    for (const [rule, text] of [["Consumer#process must generate the award ID using the fridge ID and epoch timestamp", code], [rules.id, code.replace('"AWARD#"', "userId")], [rules.id, "String userId = report.getUserId(); String awardId = ids.create(report);"], ["Consumer#process must call writer.write(userId)", code]]) assert.equal(madeFromOther(rule, text), undefined);
});

test("one save with a decided and a new change: only the new part is open", async () => {
    const { newParts } = await import("../dist/semantic/DeltaFacts.js"), done = ["Business fact coverage: complete bounded lexical extraction", "Call context coverage: complete bounded lexical shape", "Boolean logic coverage: complete"];
    const facts = (hours, ...calls) => [...(hours ? ["Business: Guard: appointment.getHoursUntilStart() >= FREE_HOURS", "Call occurrences: appointment.getHoursUntilStart = 1"] : []), ...calls.flatMap(call => [`Call occurrences: ${call} = 1`, `Reach condition: ${call} · true`]), ...done];
    const decisions = [{ requirement: "CancellationDesk#cancel must call payments.refund for every appointment, regardless of appointment.getHoursUntilStart(). Reason: Fair.", reason: "" }];
    const parts = (...args) => { const { open, decided } = newParts(...args); return [[...open], [...decided]]; };
    assert.deepEqual(parts(facts(true, "payments.refund"), facts(false, "payments.refund", "audit.record"), decisions), [["record"], ["getHoursUntilStart", "FREE_HOURS"]]);
    assert.deepEqual(parts(facts(true, "payments.refund"), facts(false, "payments.refund"), decisions)[0], []);
    assert.deepEqual(parts(facts(true, "payments.refund"), facts(true, "payments.refund", "audit.record"), decisions), [["record"], []]);
});
