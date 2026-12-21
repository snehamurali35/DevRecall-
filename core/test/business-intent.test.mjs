import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { AgentWorkspace } from "../dist/discovery/agent/AgentWorkspace.js";
import { AgenticDiscoveryService } from "../dist/discovery/agent/AgenticDiscoveryService.js";
import { DiscoveryService } from "../dist/discovery/DiscoveryService.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";
import { dependenciesFromInvestigation, mergeDependencies } from "../dist/discovery/Provenance.js";
import { compareFacts } from "../dist/semantic/DeltaFacts.js";
import { semanticFacts } from "../dist/semantic/SemanticEvidence.js";

const root="/project";
const key="demo.Membership#active";
function src(file, symbol, mode, body="v1", dataKey=key, behavior=["Return: member.isActive()"]) {
    const [className,sig]=symbol.split("#"), methodName=sig.split("(")[0];
    const method={symbol,className,methodName,lineNumber:3,annotations:[],unresolvedAnnotations:[],calls:[],hasBody:true,
        statementKinds:["ReturnStmt"],bodyFingerprint:body,dataAccessComplete:true,businessFactsComplete:true,
        dataAccesses:mode ? [{key:dataKey,mode,kind:"accessor-candidate",context:"member.isActive()"}] : [],behaviorFacts:behavior};
    return {filePath:root+"/"+file,contentFingerprint:body,methods:[method],methodLinks:[{symbol,ownerType:className,methodName,arity:1,varargs:false,calls:[]}]};
}
const writer=src("Lifecycle.java","demo.Lifecycle#deactivate(Membership)","WRITE","v1",key,["Invocation: member.setActive(false)"]);
const reader=src("ReportAccess.java","demo.ReportAccess#allowed(Membership)","READ");
const unrelated=src("Other.java","demo.Other#allowed(Subscription)","READ","v1","demo.Subscription#active");
const output=(source=writer, decisions=[])=>({analysis:{sourceFacts:source,detections:[],deploymentContext:null},memory:{schemaVersion:1,decisions},verificationResults:[]});
const answer={label:"Inactive memberships cannot download reports",reason:"Inactive memberships cannot download reports",
    consequence:"Inactive membership could gain access",currentCodeImpact:"Observed a candidate membership property access",proposedCondition:null};
const question=(anchor,evidenceIds,concernKey="inactive-access",title="Should inactive memberships be prevented from downloading reports?")=>({
    anchor,evidenceIds,category:"business-invariant",concernKey,impact:"high",confidence:"high",question:title,
    explanation:"The activation state is written in one method and used by another.",
    options:[answer,{...answer,label:"Inactive memberships may download reports"}]});
const selection={reason:answer.reason,consequence:answer.consequence,intentConfirmed:true,condition:null};
const snapshot=()=>new DependencyIndex(root,[writer,reader,unrelated]);
const anchor={id:"M1",file:"Lifecycle.java",symbol:writer.methods[0].symbol};

async function discovered(index=snapshot()) {
    const provider={generate:async prompt=>{
        if(prompt.includes("read-only investigator"))return {action:"finish"};
        const input=JSON.parse(prompt.split("INPUT:\n").at(-1));
        const facts=input.methods[0].facts;
        const local=facts.find(f=>f.text.startsWith("Data access:"));
        const remote=facts.find(f=>f.origin?.file==="ReportAccess.java" && f.origin.relationship==="data");
        assert.ok(local && remote,"both own and investigated property evidence must reach model");
        return {questions:[question("M1",[local.id,remote.id])]};
    }};
    const [q]=await new AgenticDiscoveryService(provider,{index}).generate(output(),root,[],[],5);
    assert.ok(q);
    const d=new DecisionBuilder().build(q,selection,root,output().analysis);
    d.dependencies=mergeDependencies(index.captureData(d),dependenciesFromInvestigation(q));
    return {q,d,index};
}

test("typed property index separates identical names on different declared types",()=>{
    const index=snapshot();
    assert.deepEqual(index.dataUsers(key,"read").map(e=>e.file),["ReportAccess.java"]);
    assert.deepEqual(index.dataUsers(key,"write").map(e=>e.file),["Lifecycle.java"]);
    assert.deepEqual(index.dataUsers("demo.Subscription#active").map(e=>e.file),["Other.java"]);
});
test("data agent tools only query an observed key; stale retrieved files are excluded",async()=>{
    const w=new AgentWorkspace(snapshot(),[],[anchor],async()=>false);
    assert.equal((await w.run({tool:"data_users",anchor:"M1",symbol:anchor.symbol,query:"demo.Subscription#active"})).ok,false);
    assert.equal((await w.run({tool:"data_readers",anchor:"M1",symbol:anchor.symbol,query:key})).ok,false);
    assert.deepEqual(w.extraFacts(),{});
});
test("deterministically seeds cross-method data evidence, records citation and key",async()=>{
    const {q,d}=await discovered();
    assert.deepEqual(d.dataKeys,[key]);
    assert.ok(d.evidence.some(e=>/\[M1\.T\d+\] ReportAccess.java/.test(e)));
    assert.equal(d.dependencies[0].relationship,"investigated:data:"+key);
    assert.ok(q.detection.evidence.citedFacts.some(f=>f.origin?.dataKey===key));
});
test("removing a remembered field access produces a data-count delta and historical review",async()=>{
    const {d,index}=await discovered();
    const changed=src("ReportAccess.java",reader.methods[0].symbol,null,"v2",key,["Return: true"]);
    index.update(changed);
    const plan=planDependencyReviews(output(changed,[d]),index,changed.filePath);
    assert.deepEqual([...index.affected(changed.filePath)],[d.id]);
    assert.equal(plan.jobs.length,1);
    assert.equal(plan.jobs[0].baselineKind,"recorded-method-facts");
    assert.ok(plan.jobs[0].evidence.some(f=>f.kind==="delta"&&f.text.includes("reads 1 → 0")));
    assert.ok(plan.jobs[0].evidence.some(f=>f.kind==="current"&&f.text.includes("Return: true")));
});
test("a newly introduced consumer is reviewed without inventing a historical baseline",async()=>{
    const {d,index}=await discovered();
    const newcomer=src("Export.java","demo.Export#allowed(Membership)","READ","new");
    index.update(newcomer);
    const plan=planDependencyReviews(output(newcomer,[d]),index,newcomer.filePath);
    assert.equal(plan.jobs.length,1);
    assert.equal(plan.jobs[0].baselineKind,"legacy-citations-only");
    assert.ok(plan.jobs[0].evidence.every(f=>f.kind!=="removed" && f.kind!=="added" && f.kind!=="delta"));
    assert.equal(planDependencyReviews(output(unrelated,[d]),index,unrelated.filePath).jobs.length,0);
});
test("uncited data keys are not remembered",async()=>{
    const q=(await new DiscoveryService({generate:async prompt=>{
        const input=JSON.parse(prompt.split("INPUT:\n").at(-1));
        const fact=input.methods[0].facts.find(f=>f.text.startsWith("Business:"));
        return {questions:[question("M1",[fact.id])]};
    }}).generate(output(),root,[],[],5))[0];
    const d=new DecisionBuilder().build(q,selection,root,output().analysis);
    assert.equal(d.dataKeys,undefined);
});
test("five distinct concerns on one method survive validation; accepting one does not suppress the rest",async()=>{
    const candidates=Array.from({length:5},(_,i)=>question("M1",["M1.1"],"intent-"+i,"Distinct intended behavior "+i+"?"));
    const service=new DiscoveryService({generate:async()=>({questions:candidates})});
    const qs=await service.generate(output(),root,[],[],5);
    assert.equal(qs.length,5);
    const d=new DecisionBuilder().build(qs[0],selection,root,output().analysis);
    const remaining=await service.generate(output(writer,[d]),root,[],[],5);
    assert.equal(remaining.length,4);
});
test("large file batches every uniquely identified method, not just first six",async()=>{
    const methods=Array.from({length:10},(_,i)=>({...writer.methods[0],symbol:"demo.Lifecycle#m"+i+"()",methodName:"m"+i}));
    const source={...writer,methods};let calls=0;
    const service=new DiscoveryService({generate:async prompt=>{
        calls++;
        const input=JSON.parse(prompt.split("INPUT:\n").at(-1));
        return {questions:input.methods.map(a=>question(a.anchor,[a.facts[0].id],"intent","What is the required behavior of "+a.symbol+"?"))};
    }});
    const qs=await service.generate(output(source),root,[],[],Infinity);
    assert.equal(calls,4);assert.equal(qs.length,10);
});
test("old snapshots and incomplete facts do not manufacture field removals",()=>{
    const before=semanticFacts(reader.methods[0]);
    const legacy=before.filter(f=>!f.startsWith("Business")&&!f.startsWith("Data access"));
    const partial=semanticFacts({...reader.methods[0],businessFactsComplete:false,dataAccessComplete:false,dataAccesses:[],behaviorFacts:[]});
    assert.ok(!compareFacts(legacy,before,"active").added.some(f=>f.startsWith("Data access")));
    assert.ok(!compareFacts(before,partial,"active").removed.some(f=>f.startsWith("Data access")));
});
test("non-persistence calculation and guard changes appear as before/after evidence",()=>{
    const before=semanticFacts({...writer.methods[0],behaviorFacts:["Local initialization: subtotal = base - discount","Return: subtotal * tax"]});
    const after=semanticFacts({...writer.methods[0],behaviorFacts:["Return: base * tax - discount"]});
    const diff=compareFacts(before,after,"Discount applies before tax");
    assert.ok(diff.removed.some(f=>f.includes("subtotal = base - discount")));
    assert.ok(diff.added.some(f=>f.includes("base * tax - discount")));
});
