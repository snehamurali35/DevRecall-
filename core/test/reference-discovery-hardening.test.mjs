import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { AgentWorkspace } from "../dist/discovery/agent/AgentWorkspace.js";
import { AgenticDiscoveryService } from "../dist/discovery/agent/AgenticDiscoveryService.js";
import { INVESTIGATED_PREFIX, dependenciesFromInvestigation, mergeDependencies } from "../dist/discovery/Provenance.js";

const root = "/project";
const file = "PaymentService.java", consumerFile = "ReconciliationService.java";
const symbol = "demo.PaymentService#complete()", consumer = "demo.ReconciliationService#reconcile()";
const repoCall = {targetType:"demo.PaymentRepository",methodName:"save",arity:1};
const source = (file,symbol,calls,links=[],fingerprint="v1") => {
    const [className,sig] = symbol.split("#");
    const methodName = sig.split("(")[0];
    const method = {symbol,className,methodName,lineNumber:1,calls,hasBody:true,annotations:[],
        unresolvedAnnotations:[],statementKinds:["ExpressionStmt"],modifiers:["public"],returnType:"void",
        bodyFingerprint:fingerprint,semanticShape:[],semanticShapeComplete:false};
    return {filePath:root+"/"+file,methods:[method],contentFingerprint:fingerprint,
        methodLinks:[{symbol,ownerType:className,methodName,arity:0,varargs:false,calls:links}]};
};
const origin = source(file,symbol,["paymentRepository.save"],[repoCall]);
const typedHit = source(consumerFile,consumer,["paymentRepository.save"],[repoCall]);
const nameOnly = source("Other.java","demo.Other#doWork()",["unresolved.save"]);
const output = (facts=origin) => ({analysis:{detections:[],deploymentContext:null,sourceFacts:facts},
    memory:{schemaVersion:1,decisions:[]},verificationResults:[]});
const anchor = {id:"M1", file, symbol};
const answer = {label:"Preserve payment writes",reason:"Reconciliation relies on payment writes",consequence:"State may diverge",
    currentCodeImpact:"Observed save calls; shared storage unverified",proposedCondition:null};
const question = (ids,extra={}) => ({anchor:"M1",evidenceIds:ids,category:"data-integrity",concernKey:"payment-write-contract",
    impact:"high",confidence:"high",question:"Should completion and reconciliation preserve payment writes?",
    explanation:"Both methods contain a save call; if they write the same record, removing one changes reconciliation.",
    options:[answer,{...answer,label:"Writes may differ"}],...extra});
function scripted(steps, makeQuestion) {
    let n = 0; const prompts = [];
    return {prompts, provider:{generate:async(prompt,schema) => {
        prompts.push({prompt,schema});
        if (prompt.includes("read-only investigator")) {
            return steps[n++] ?? {action:"finish",tool:"none",anchor:"none",symbol:"none",query:"none"};
        }
        return {questions:[makeQuestion()]};
    }}};
}
const lookup = {tool:"find_references",anchor:"M1",symbol,query:"save"};
const quiet = async run => {
    const original = console.log; const lines = [];
    console.log = (...a) => lines.push(a.join(" "));
    try { return {value: await run(), lines}; } finally { console.log = original; }
};

test("generic names match only on a declared type, persistence verbs match by name", () => {
    const listAdd = {targetType:"java.util.List",methodName:"add",arity:1};
    const a = source("A.java","demo.A#run()",["items.add"],[listAdd]);
    const typed = source("B.java","demo.B#m()",["names.add"],[listAdd]);
    const loose = source("C.java","demo.C#m()",["other.add"]);
    const index = new DependencyIndex(root,[a,typed,loose]);
    assert.deepEqual(index.references("A.java","demo.A#run()","add").map(h => h.entry.file),["B.java"]);
    const bareOrigin = source("A.java","demo.A#run()",["items.add"]);
    const bare = new DependencyIndex(root,[bareOrigin,loose]);
    assert.deepEqual(bare.references("A.java","demo.A#run()","add"),[]);
    const withSave = new DependencyIndex(root,[origin,nameOnly]);
    assert.equal(withSave.references(file,symbol,"save").length,1);
    assert.equal(withSave.references(file,symbol,"save",3,true).length,0);
});

test("same-directory candidates rank ahead of distant ones with equal match strength", () => {
    const near = source("pay/Near.java","demo.Near#m()",["x.save"]);
    const far = source("zzz/Far.java","demo.Far#m()",["x.save"]);
    const o = source("pay/Origin.java","demo.Origin#m()",["repo.save"]);
    const index = new DependencyIndex(root,[o,far,near]);
    assert.deepEqual(index.references("pay/Origin.java","demo.Origin#m()","save").map(h => h.entry.file),["pay/Near.java","zzz/Far.java"]);
});

test("a same-name candidate alone does not start an investigation or add a model call", async () => {
    const index = new DependencyIndex(root,[origin,nameOnly]);
    const w = new AgentWorkspace(index,[],[anchor]);
    assert.equal(w.hasNeighbors(),false);
    assert.equal(w.hasReferenceCandidates(),false);
    const {provider,prompts} = scripted([],() => question(["M1.1"]));
    await quiet(() => new AgenticDiscoveryService(provider,{index}).generate(output(),root,[],[],2));
    assert.equal(prompts.length,1);
    assert.equal(prompts.some(p => p.prompt.includes("read-only investigator")),false);
});

test("the fallback seeds only declared-type candidates", async () => {
    const index = new DependencyIndex(root,[origin,nameOnly]);
    const w = new AgentWorkspace(index,[],[anchor]);
    assert.equal(await w.seedEmptyReferences(),0);
    const typedIndex = new DependencyIndex(root,[origin,typedHit,nameOnly]);
    const w2 = new AgentWorkspace(typedIndex,[],[anchor]);
    assert.ok(await w2.seedEmptyReferences() > 0);
    assert.deepEqual([...new Set(w2.extraSources().M1.map(s => s.referenceMatch))],["declared-type-candidate"]);
});

test("a same-name fact cannot carry a question alone and is never stored as a dependency", async () => {
    const index = new DependencyIndex(root,[origin,typedHit,nameOnly]);
    const steps = [{action:"lookup",...lookup}];
    const weakOnly = scripted(steps,() => question(["M1.T2"]));
    const rejected = await quiet(() => new AgenticDiscoveryService(weakOnly.provider,{index}).generate(output(),root,[],[],2));
    assert.deepEqual(rejected.value,[]);
    assert.ok(rejected.lines.some(l => /rejected.*no behavioral evidence/.test(l)));

    const mixed = scripted([{action:"lookup",...lookup}],() => question(["M1.1","M1.T1","M1.T2"]));
    const accepted = await quiet(() => new AgenticDiscoveryService(mixed.provider,{index}).generate(output(),root,[],[],2));
    const [q] = accepted.value;
    assert.ok(q);
    assert.equal(q.detection.evidence.investigated.length,2);
    assert.deepEqual(dependenciesFromInvestigation(q).map(d => d.file),[consumerFile]);
});

test("merge keeps one dependency per method and prefers the stronger relationship", () => {
    const dep = (relationship) => ({file:"A.java",symbol:"demo.A#m()",relationship,methodFingerprint:"v1",facts:[]});
    const reference = dep(INVESTIGATED_PREFIX + "reference:save");
    const caller = dep(INVESTIGATED_PREFIX + "caller");
    const callee = dep("callee");
    assert.deepEqual(mergeDependencies([callee],[reference]).map(d => d.relationship),["callee"]);
    assert.deepEqual(mergeDependencies([],[reference,caller]).map(d => d.relationship),[INVESTIGATED_PREFIX + "caller"]);
    assert.deepEqual(mergeDependencies([],[reference]).map(d => d.relationship),[INVESTIGATED_PREFIX + "reference:save"]);
    const other = {...reference,file:"B.java"};
    assert.equal(mergeDependencies([callee],[reference,other]).length,2);
});

test("the discovery prompt carries its input once and step prompts stay compact", async () => {
    const index = new DependencyIndex(root,[origin,typedHit]);
    const {provider,prompts} = scripted([{action:"lookup",...lookup}],() => question(["M1.T1"]));
    await quiet(() => new AgenticDiscoveryService(provider,{index}).generate(output(),root,[],[],2));
    const discovery = prompts.at(-1).prompt;
    assert.equal(discovery.split('"methods":[').length - 1,1);
    const second = prompts.find((p,i) => i === 1 && p.prompt.includes("read-only investigator"));
    assert.ok(second);
    assert.match(second.prompt,/"id":"M1\.T1"/);
    assert.match(second.prompt,/"match":"declared-type-candidate"/);
    assert.doesNotMatch(second.prompt,/"relationship":"reference"/);
    assert.deepEqual(prompts[0].schema.properties.query.enum.sort(),["none","save"]);
});

test("rejections are logged with a reason", async () => {
    const index = new DependencyIndex(root,[origin,typedHit]);
    const {provider} = scripted([],() => question(["M1.1"],{confidence:"medium"}));
    const result = await quiet(() => new AgenticDiscoveryService(provider,{index}).generate(output(),root,[],[],2));
    assert.deepEqual(result.value,[]);
    assert.ok(result.lines.some(l => /question rejected \(M1\): confidence is medium, not high/.test(l)));
});
