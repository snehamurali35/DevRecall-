import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { AgentWorkspace } from "../dist/discovery/agent/AgentWorkspace.js";
import { AgenticDiscoveryService } from "../dist/discovery/agent/AgenticDiscoveryService.js";
import { dependenciesFromInvestigation, investigatedSources, mergeDependencies } from "../dist/discovery/Provenance.js";
import { isQuestionCurrent } from "../dist/discovery/DiscoveryEvidence.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";

const root = "/project";
const file = "PaymentService.java", consumerFile = "ReconciliationService.java";
const symbol = "demo.PaymentService#complete()", consumer = "demo.ReconciliationService#reconcile()";
const source = (file,symbol,calls,links=[],fingerprint="v1",shape=[]) => {
    const [className,sig] = symbol.split("#");
    const methodName = sig.split("(")[0];
    const method = {symbol,className,methodName,lineNumber:1,calls,hasBody:true,annotations:[],
        unresolvedAnnotations:[],statementKinds:["ExpressionStmt"],modifiers:["public"],returnType:"void",
        bodyFingerprint:fingerprint,semanticShape:shape,semanticShapeComplete:shape.length>0};
    return {filePath:root+"/"+file,methods:[method],contentFingerprint:fingerprint,
        methodLinks:[{symbol, ownerType:className,methodName,arity:0,varargs:false,calls:links}]};
};
const origin = source(file,symbol,["paymentRepository.save"],[{targetType:"demo.PaymentRepository",methodName:"save",arity:1}]);
const linked = source(consumerFile,consumer,["paymentRepository.save"],[{targetType:"demo.PaymentRepository",methodName:"save",arity:1}]);
const namesOnly = source("Other.java","demo.Other#doWork()",["unresolved.save"]);
const wrong = source("Wrong.java","demo.Wrong#doWork()",["paymentRepository.saveAll","payments.unsave"]);
const makeIndex = () => new DependencyIndex(root,[origin,linked,namesOnly,wrong]);
const output = (facts=origin,decisions=[]) => ({analysis:{detections:[],deploymentContext:null,sourceFacts:facts},
    memory:{schemaVersion:1,decisions},verificationResults:[]});
const anchor = {id:"M1", file, symbol};
const ws = (index=makeIndex(),isFresh) => new AgentWorkspace(index,[],[anchor],isFresh);
const lookup = {tool:"find_references",anchor:"M1",symbol,query:"save"};
const answer = {label:"Preserve payment writes",reason:"The reconciliation path relies on writing payment state",consequence:"State may diverge",currentCodeImpact:"Both methods have observed save calls; shared storage unverified",proposedCondition:null};
const question = ids => ({anchor:"M1",evidenceIds:ids,category:"data-integrity",concernKey:"payment-write-contract",impact:"high",confidence:"high",
    question:"Should completion and reconciliation preserve payment writes?",explanation:"Both methods contain a save call; if they write the same payment record, removing one may change reconciliation.",
    options:[answer,{...answer,label:"Writes may differ"}]});
function scripted(steps, ids) {
    let n=0; const prompts=[];
    return {prompts,provider:{generate:async(prompt,schema)=>{
        prompts.push({prompt,schema});
        if (prompt.includes("read-only investigator")) return steps[n++] ?? {action:"finish",tool:"none",anchor:"none",symbol:"none",query:"none"};
        return {questions:[question(ids)]};
    }}};
}

test("find references works across files with no resolved call graph edge and matches exact names only",()=>{
    const index=makeIndex();
    assert.deepEqual(index.callees(file,symbol),[]);
    assert.deepEqual(index.callers(file,symbol),[]);
    assert.deepEqual(index.referenceQueries(file,symbol),["complete","save"]);
    const hits=index.references(file,symbol,"save");
    assert.deepEqual(hits.map(h=>h.entry.file),[consumerFile,"Other.java"]);
    assert.equal(hits[0].match,"declared-type-candidate");
    assert.equal(hits[1].match,"same-name-candidate");
    assert.deepEqual(index.references(file,symbol,"saveAll"),[]);
    assert.equal(index.references(file,symbol,"save",1).length,1);
});

test("find references preserves exact source identity, rejects unobserved names and stays bounded",async()=>{
    const w=ws();
    assert.equal(w.hasNeighbors(),false);
    assert.equal(w.hasReferenceCandidates(),true);
    assert.equal((await w.run({...lookup,query:"password"})).ok,false);
    assert.equal((await w.run(lookup)).ok,true);
    assert.equal((await w.run(lookup)).note,"Lookup already performed.");
    const sources=w.extraSources().M1;
    assert.ok(sources.length<=6);
    assert.ok(sources.some(s=>s.file===consumerFile && s.referenceName==="save" && s.referenceMatch==="declared-type-candidate"));
    assert.ok(sources.every(s=>s.relationship==="reference"));
    assert.ok(sources.every(s=>s.facts.some(f=>f==="Function reference occurrences: save = 1")));
    assert.ok(w.allowedSymbols("M1").includes(consumer));
    assert.ok(!w.extraFacts().M1.some(f=>f.includes("saveAll")));
});

test("reference facts and structured origins are citable, persisted and associated with later edits",async()=>{
    const index=makeIndex();
    const {provider,prompts}=scripted([{action:"lookup",...lookup}],["M1.1","M1.T1"]);
    const [q]=await new AgenticDiscoveryService(provider,{index}).generate(output(),root,[],[],2);
    assert.ok(q);
    const [s]=investigatedSources(q);
    assert.equal(s.file,consumerFile);
    assert.equal(s.referenceName,"save");
    assert.equal(q.detection.evidence.citedFacts[1].origin.file,consumerFile);
    assert.match(prompts.at(-1).prompt,/"referenceName":"save"/);
    const deps=dependenciesFromInvestigation(q);
    assert.equal(deps[0].relationship,"investigated:reference:save");
    const decision=new DecisionBuilder().build(q,{reason:"Payment writes must remain",consequence:"Changed state",intentConfirmed:true,condition:null},root,output().analysis);
    decision.dependencies=mergeDependencies([],deps);
    assert.ok(decision.evidence.some(e=>e.includes("[M1.T1] "+consumerFile)));
    assert.equal(isQuestionCurrent(q,output(),{method:(f,s)=>index.method(f,s)?.method}),true);
    const changed=source(consumerFile,consumer,["audit.log"],[],"v2");
    index.update(changed);
    assert.equal(isQuestionCurrent(q,output(),{method:(f,s)=>index.method(f,s)?.method}),false);
    const plan=planDependencyReviews(output(changed,[decision]),index,changed.filePath);
    assert.ok(index.affected(consumerFile).has(decision.id));
    assert.equal(plan.jobs.length,1);
    assert.match(plan.jobs[0].relatedContext.relationship,/original name no longer observed/);
    assert.ok(plan.jobs[0].evidence.some(f=>f.kind==="delta" && f.text.includes("Function reference occurrences changed: save 1 → 0")));
    assert.ok(plan.jobs[0].evidence.some(f=>f.kind==="current" && f.text.includes("Function reference occurrences: save = 0")));
    assert.ok(plan.jobs[0].evidence.some(f=>f.kind==="context" && f.text.includes("not a resolved call chain")));
});

test("if a model finishes without evidence, bounded reference fallback provides context without extra model calls",async()=>{
    const {provider,prompts}=scripted([],["M1.T1"]);
    const [q]=await new AgenticDiscoveryService(provider,{index:makeIndex()}).generate(output(),root,[],[],2);
    assert.equal(prompts.length,2);
    assert.equal(investigatedSources(q)[0].file,consumerFile);
});
test("uncited lookup results are not persisted as dependencies",async()=>{
    const {provider}=scripted([{action:"lookup",...lookup}],["M1.1"]);
    const [q]=await new AgenticDiscoveryService(provider,{index:makeIndex()}).generate(output(),root,[],[],2);
    assert.deepEqual(dependenciesFromInvestigation(q),[]);
});
test("stale references are excluded and refreshed missing occurrences are not cited",async()=>{
    const index=makeIndex();
    const w=ws(index,async f=>{
        if (f===consumerFile) index.update(source(consumerFile,consumer,["audit.log"],[],"v2"));
        return f===consumerFile;
    });
    assert.equal((await w.run(lookup)).ok,false);
    assert.deepEqual(w.extraFacts(),{});
});

test("attempt outcomes are visible to the model before another tool decision",async()=>{
    const {provider,prompts}=scripted([{action:"lookup",tool:"callees",anchor:"M1",symbol,query:"none"},
        {action:"lookup",...lookup}],["M1.T1"]);
    await new AgenticDiscoveryService(provider,{index:makeIndex()}).generate(output(),root,[],[],2);
    assert.match(prompts[1].prompt,/ATTEMPTED LOOKUPS AND OUTCOMES/);
    assert.match(prompts[1].prompt,/No new facts/);
});
test("focused occurrence count supports changes after the ordinary lexical call budget",async()=>{
    const many=Array.from({length:20},(_,i)=>"audit.log"+i);
    const before=source(consumerFile,consumer,[...many,"paymentRepository.save"],[{targetType:"demo.PaymentRepository",methodName:"save",arity:1}],"before");
    const index=new DependencyIndex(root,[origin,before]);
    const {provider}=scripted([{action:"lookup",...lookup}],["M1.T1"]);
    const [q]=await new AgenticDiscoveryService(provider,{index}).generate(output(),root,[],[],2);
    const decision=new DecisionBuilder().build(q,{reason:"Preserve save",consequence:"Missing state",intentConfirmed:true,condition:null},root,output().analysis);
    decision.dependencies=dependenciesFromInvestigation(q);
    const after=source(consumerFile,consumer,many,[],"after");
    index.update(after);
    const [job]=planDependencyReviews(output(after,[decision]),index,after.filePath).jobs;
    assert.ok(job.evidence.some(f=>f.kind==="delta" && f.text.includes("Function reference occurrences changed: save 1 → 0")));
});

test("explicit mention of a retrieved method without its citation is rejected",async()=>{
    const {provider}=scripted([{action:"lookup",...lookup}],["M1.1"]);
    const original=provider.generate;
    provider.generate=async(prompt,schema)=>{
        const row=await original(prompt,schema);
        if (row.questions) row.questions[0].explanation="ReconciliationService#reconcile has a save call.";
        return row;
    };
    assert.deepEqual(await new AgenticDiscoveryService(provider,{index:makeIndex()}).generate(output(),root,[],[],2),[]);
});
