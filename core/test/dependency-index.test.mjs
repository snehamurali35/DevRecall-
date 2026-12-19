import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { SemanticReviewService } from "../dist/semantic/SemanticReviewService.js";
import { captureSemanticBaseline } from "../dist/semantic/SemanticEvidence.js";

const root="/project", anchorFile="OrderAccessService.java", depFile="OrderRepository.java";
const anchorSymbol="demo.OrderAccessService#visibleOrders(String)", depSymbol="demo.OrderRepository#findVisible(String)";
const method=(symbol,calls,bodyFingerprint)=>({symbol,className:symbol.split("#")[0],
    methodName:symbol.split("#")[1].split("(")[0],lineNumber:3,annotations:[],unresolvedAnnotations:[],
    calls,hasBody:true,bodyFingerprint,statementKinds:["ReturnStmt"]});
const linked=(m,calls,arity=1)=>({symbol:m.symbol,ownerType:m.className,methodName:m.methodName,arity,varargs:false,calls});
const a=method(anchorSymbol,["repository.findVisible"],"before-a");
const b=method(depSymbol,["data.findByOwner"],"before-b");
const c={...b,calls:["data.findAll"],bodyFingerprint:"after-b"};
const unrelated=method("demo.OrderRepository#unrelated()",["data.other"],"unrelated");
const source=(file,methods,methodLinks)=>({filePath:root+"/"+file,methods,methodLinks,contentFingerprint:"test"});
const anchor=source(anchorFile,[a],[linked(a,[{targetType:"demo.OrderRepository",methodName:"findVisible",arity:1}])]);
const dependency=(m=b,other=unrelated)=>source(depFile,[m,other],[linked(m,[]),linked(other,[],0)]);
const index=()=>new DependencyIndex(root,[anchor,dependency()]);
const decision=()=>({id:"DEC-ownership",status:"accepted",condition:null,category:"business-invariants",
    reason:"Only orders owned by the requester are visible",requirement:"Repository queries must restrict results to the requesting owner",
    title:"Who can see these orders?",consequence:"Other owners' orders could be returned",source:{file:anchorFile,
        symbol:anchorSymbol,fingerprint:"",patternId:"AI_DISCOVERED_CONCERN"},
    semanticBaseline:captureSemanticBaseline({sourceFacts:anchor},anchor.filePath,anchorSymbol),
    dependencies:index().capture(anchorFile,anchorSymbol)});
const output=(facts,decisions)=>({analysis:{sourceFacts:facts,detections:[],deploymentContext:null},
    verificationResults:[],memory:{schemaVersion:1,decisions}});
const plan=(facts,ds=[decision()],i=index())=>{
    i.update(facts);
    return planDependencyReviews(output(facts,ds),i,facts.filePath);
};

test("forward and reverse maps select both decisions and only related files",()=>{
    const i=index(), d=decision();
    i.rebuildDecisions([d,{...d,id:"DEC-second"},{...d,id:"DEC-dismissed",status:"dismissed"}]);
    assert.deepEqual([...i.decisionToFiles.get(d.id)],[anchorFile,depFile]);
    assert.deepEqual([...i.affected(root+"/"+depFile)],["DEC-ownership","DEC-second"]);
    assert.equal(i.affected("Other.java").size,0);
});
test("baseline captured with related method identity and lexical facts",()=>{
    const [dep]=decision().dependencies;
    assert.equal(dep.symbol,depSymbol);
    assert.equal(dep.file,depFile);
    assert.ok(dep.facts.some(f=>f.includes("data.findByOwner")));
});
test("cross-file code change produces a job without a new detector or executable condition",()=>{
    const p=plan(dependency(c));
    assert.equal(p.jobs.length,1);
    const j=p.jobs[0];
    assert.equal(j.decision.id,"DEC-ownership");
    assert.equal(j.relatedContext.changedFile,depFile);
    assert.equal(j.baselineKind,"recorded-method-facts");
    assert.ok(j.evidence.some(f=>f.kind==="removed"&&f.text.includes("data.findByOwner")));
    assert.ok(j.evidence.some(f=>f.kind==="added"&&f.text.includes("data.findAll")));
    assert.ok(j.evidence.some(f=>f.kind==="context"&&f.text.includes(anchorSymbol)));
});
test("unrelated change inside linked file and revert do not schedule model review",()=>{
    assert.equal(plan(dependency(b,{...unrelated,bodyFingerprint:"updated"})).jobs.length,0);
    assert.equal(plan(dependency()).unchanged.length,1);
});
test("legacy decisions can be checked but are not given a fabricated previous snapshot",()=>{
    const p=plan(dependency(c),[{...decision(),dependencies:undefined}]);
    assert.equal(p.jobs[0].baselineKind,"legacy-citations-only");
    assert.ok(!p.jobs[0].evidence.some(f=>["added","removed"].includes(f.kind)));
});
test("missing previously linked method remains associated and is reported unavailable",()=>{
    const i=index(), d=decision();
    const empty=source(depFile,[],[]);
    const p=plan(empty,[d],i);
    assert.equal(i.affected(depFile).size,1);
    assert.equal(p.unavailable.length,1);
    assert.equal(p.jobs.length,0);
});
test("ambiguous calls with same arity and varargs do not guess a link",()=>{
    const i=index(), over={...b,symbol:"demo.OrderRepository#findVisible(Integer)"};
    i.update(source(depFile,[b,over],[linked(b,[]),linked(over,[])]));
    assert.deepEqual(i.capture(anchorFile,anchorSymbol),[]);
    i.update(source(depFile,[b,over],[linked(b,[]),{...linked(over,[],2),varargs:true}]));
    assert.deepEqual(i.capture(anchorFile,anchorSymbol),[]);
});
test("cross-file model must cite changed-method current facts and a real delta",async()=>{
    const j=plan(dependency(c)).jobs[0];
    const current=j.evidence.find(f=>f.kind==="current"&&f.text.includes("data.findAll"));
    const delta=j.evidence.find(f=>f.kind==="added"&&f.text.includes("data.findAll"));
    const context=j.evidence.find(f=>f.kind==="context");
    const result={status:"potential-conflict",confidence:"high",explanation:"The candidate repository query no longer uses the owner-specific call; it could return other owners' orders.",consequence:"Order visibility could widen."};
    const run=evidenceIds=>new SemanticReviewService({generate:async()=>({results:[{...result,reviewId:"J1",decisionId:j.decision.id,evidenceIds:evidenceIds.map(id=>"J1."+id)}]})}).review(j);
    assert.equal((await run([current.id,delta.id])).status,"POTENTIAL_CONFLICT");
    assert.equal((await run([context.id,delta.id])).status,"UNKNOWN");
    assert.equal((await run([current.id,"made-up"])).status,"UNKNOWN");
});
test("a two-hop graph tracks both candidate dependencies",()=>{
    const i=index(), store=method("demo.Store#query(String)",["records.findByOwner"],"store-before");
    i.update(source(depFile,[b],[linked(b,[{targetType:"demo.Store",methodName:"query",arity:1}])]));
    i.update(source("Store.java",[store],[linked(store,[])]));
    assert.deepEqual(i.capture(anchorFile,anchorSymbol).map(d=>d.file),[depFile,"Store.java"]);
    const last=i.targets(anchorFile,anchorSymbol)[1];
    assert.deepEqual(last.contextFiles,[anchorFile,depFile,"Store.java"]);
});

test("historical prompt keeps fact IDs and relationship but avoids repeated method paths",async()=>{
    const j=plan(dependency(c)).jobs[0];
    const selected=j.evidence.find(f=>f.kind==="current"&&f.text.includes("data.findAll"));
    const delta=j.evidence.find(f=>f.kind==="added"&&f.text.includes("data.findAll"));
    let input, schema;
    const reviewer=new SemanticReviewService({generate:async(prompt,format)=>{
        input=JSON.parse(prompt.split("INPUT:\n")[1]);
        schema=format;
        return {results:[{reviewId:"J1",decisionId:j.decision.id,status:"potential-conflict",confidence:"high",evidenceIds:["J1."+selected.id,"J1."+delta.id],
            explanation:"The query may include other owners' records.",consequence:"Order visibility could widen."}]};
    }});
    const result=await reviewer.review(j);
    assert.equal(result.status,"POTENTIAL_CONFLICT");
    assert.equal(input.reviews[0].relationship.changedFile,depFile);
    assert.ok(input.reviews[0].facts["J1."+selected.id].includes("data.findAll"));
    assert.ok(!input.reviews[0].facts["J1."+selected.id].includes(depFile));
    assert.equal(Object.keys(input.reviews[0].facts).length,j.evidence.length);
    assert.equal(schema.properties.results.items.properties.explanation.maxLength,300);
    assert.equal(schema.properties.results.items.properties.evidenceIds.maxItems,3);
    assert.equal(result.evidence[0].text,selected.text);
});

test("diagnostic location comes from current changed dependency symbol, not historical anchor or AI text",async()=>{
    const {locateHistoricalMethod}=await import("../dist/semantic/HistoricalLocation.js");
    const j=plan(dependency(c)).jobs[0];
    const moved={...c,lineNumber:27};
    const facts=dependency(moved);
    assert.deepEqual(locateHistoricalMethod(facts,root,facts.filePath,j),{
        file:root+"/"+depFile,symbol:depSymbol,lineNumber:27
    });
    assert.equal(locateHistoricalMethod(anchor,root,anchor.filePath,j),undefined);
    assert.equal(locateHistoricalMethod({...facts,methods:[moved,moved]},root,facts.filePath,j),undefined);
    assert.equal(locateHistoricalMethod(dependency({...c,lineNumber:-1}),root,facts.filePath,j),undefined);
    assert.equal(locateHistoricalMethod(facts,root,facts.filePath,{...j,relatedContext:{...j.relatedContext,changedFile:"../outside.java"}}),undefined);
});

test("cross-file count evidence uses the stored method name and is prioritized without a hardcoded category",async()=>{
    const repeated={...b,calls:["data.findByOwner","data.findByOwner"],bodyFingerprint:"two-calls"};
    const d={...decision(),requirement:"Invoke data.findByOwner at most once.",category:"custom-domain-rule"};
    const j=plan(dependency(repeated),[d]).jobs[0];
    const count=j.evidence.find(f=>f.kind==="current"&&f.text.endsWith("data.findByOwner = 2"));
    const reviewer=new SemanticReviewService({generate:async(prompt)=>{
        const input=JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
        const delta=j.evidence.find(f=>f.kind==="delta"&&f.text.includes("data.findByOwner 1 → 2"));
        assert.deepEqual(input.focusEvidenceIds,["J1."+count.id,"J1."+delta.id]);
        assert.equal(input.facts["J1."+count.id],"Call occurrences: data.findByOwner = 2");
        assert.equal(input.category,"custom-domain-rule");
        return {results:[{reviewId:"J1",decisionId:d.id,status:"no-conflict-observed",confidence:"high",
            evidenceIds:[],explanation:"No conflict.",consequence:"None."}]};
    }});
    const [result]=await reviewer.reviewBatch([j]);
    assert.match(result.failure,/omitted relevant repeated-operation count evidence/);
});

test("cross-file guard removal emits a comparable lexical context delta", () => {
    const guarded={...b,semanticShapeComplete:true,semanticShape:["BlockStmt","  IfStmt","    NameExpr",
        "      SimpleName: owned","    ExpressionStmt","      MethodCallExpr","        NameExpr",
        "          SimpleName: data","        SimpleName: findByOwner"]};
    const changed={...guarded,bodyFingerprint:"no-guard",semanticShape:["BlockStmt","  ExpressionStmt",
        "    MethodCallExpr","      NameExpr","        SimpleName: data","      SimpleName: findByOwner"]};
    const i=index();
    i.update(dependency(guarded));
    const d={...decision(),requirement:"data.findByOwner only if owned",dependencies:i.capture(anchorFile,anchorSymbol)};
    const [j]=plan(dependency(changed),[d],i).jobs;
    assert.ok(j.evidence.some(f=>f.kind==="delta" && f.text.includes("if-then(cond: owned) → no enclosing context observed")));
    const legacy={...d,dependencies:d.dependencies.map(dep=>({...dep,facts:dep.facts.filter(f=>!f.startsWith("Call context"))}))};
    const [old]=plan(dependency(changed),[legacy],i).jobs;
    assert.ok(!old.evidence.some(f=>f.kind==="delta" && f.text.startsWith("Call context changed")));
});
