import test from "node:test";
import assert from "node:assert/strict";
import { controlContextFacts, CONTEXT_COMPLETE, CONTEXT_PARTIAL } from "../dist/semantic/ControlContext.js";
import { deltaFacts, intentOperations, compareFacts } from "../dist/semantic/DeltaFacts.js";
import { classifyIntent } from "../dist/semantic/InvariantHints.js";
import { semanticFacts, planSemanticReviews, captureSemanticBaseline } from "../dist/semantic/SemanticEvidence.js";
import { methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";

// Shape as produced by SourceFactsExtractor: two spaces per depth, literals redacted.
const guarded = [
 "BlockStmt","  IfStmt","    NameExpr","      SimpleName: approved","    ExpressionStmt","      MethodCallExpr",
 "        NameExpr","          SimpleName: payments","        SimpleName: refund","        NameExpr","          SimpleName: orderId"];
const unguarded = [
 "BlockStmt","  ExpressionStmt","    MethodCallExpr","      NameExpr","        SimpleName: payments","      SimpleName: refund"];
const earlyExit = [
 "BlockStmt","  IfStmt","    UnaryExpr: !","      NameExpr","        SimpleName: approved","    ReturnStmt",
 "  ExpressionStmt","    MethodCallExpr","      NameExpr","        SimpleName: payments","      SimpleName: refund"];
const inFinally = [
 "BlockStmt","  TryStmt","    BlockStmt","      ExpressionStmt","        MethodCallExpr","          NameExpr","            SimpleName: a","          SimpleName: open",
 "    BlockStmt","      ExpressionStmt","        MethodCallExpr","          NameExpr","            SimpleName: a","          SimpleName: close"];

test("guarded, unguarded, early-exit and finally contexts are distinguished", () => {
    assert.deepEqual(controlContextFacts(guarded,true), ["Call context: payments.refund · if-then(cond: approved)", CONTEXT_COMPLETE]);
    assert.deepEqual(controlContextFacts(unguarded,true), ["Call context: payments.refund · no enclosing context observed", CONTEXT_COMPLETE]);
    assert.deepEqual(controlContextFacts(earlyExit,true), ["Call context: payments.refund · after-early-exit(cond: !approved)", CONTEXT_COMPLETE]);
    assert.deepEqual(controlContextFacts(inFinally,true), ["Call context: a.open · try","Call context: a.close · finally", CONTEXT_COMPLETE]);
});

test("truncated syntax is flagged and empty shapes yield no facts", () => {
    assert.ok(controlContextFacts(guarded,false).some(f => /incomplete/.test(f)));
    assert.deepEqual(controlContextFacts([],true), []);
    assert.deepEqual(controlContextFacts(undefined,undefined), []);
});

const method = shape => ({symbol:"d.R#r(String)",className:"d.R",methodName:"r",lineNumber:1,annotations:[],unresolvedAnnotations:[],
    calls:["payments.refund"],hasBody:true,statementKinds:["IfStmt"],modifiers:[],returnType:"void",bodyFingerprint:"x",semanticShape:shape,semanticShapeComplete:true});

test("removing a guard yields a context delta that is intent-relevant", () => {
    const before = semanticFacts(method(guarded)), after = semanticFacts(method(unguarded));
    const deltas = deltaFacts(before, after, "payments.refund must not run unless approved");
    assert.ok(deltas.some(d => d.startsWith("Call context changed: payments.refund: if-then(cond: approved) → no enclosing context observed")));
});

test("count and order deltas are computed locally", () => {
    const f = calls => calls.map((c,i) => "Lexical call "+(i+1)+": "+c);
    const counts = (m) => Object.entries(m).map(([k,v]) => "Call occurrences: "+k+" = "+v);
    const d = deltaFacts([...f(["a.x","b.y"]),...counts({"a.x":1,"b.y":1})], [...f(["b.y","a.x","a.x"]),...counts({"a.x":2,"b.y":1})], "a.x only once");
    assert.ok(d.includes("Call count changed: a.x 1 → 2"));
    assert.ok(d.some(x => x.startsWith("Lexical first-call order changed: a.x, b.y → b.y, a.x")));
    assert.equal(deltaFacts(f(["a.x"]), f(["a.x"]), "x").length, 0);
});

test("legacy baselines without context facts do not fabricate context changes", () => {
    const file = "/p/R.java", sym = "d.R#r(String)";
    const old = method(guarded);
    const baselineFacts = semanticFacts(old).filter(f => !f.startsWith("Call context"));
    const decision = {id:"D1",category:"c",title:"t",reason:"payments.refund only if approved",requirement:"payments.refund only if approved",
        source:{file:"R.java",symbol:sym,fingerprint:methodFingerprint(old),patternId:"AI_DISCOVERED_CONCERN"},condition:null,
        consequence:"x",status:"accepted",semanticBaseline:{methodFingerprint:methodFingerprint(old),facts:baselineFacts}};
    const changed = {...method(unguarded), bodyFingerprint:"y", statementKinds:["ExpressionStmt"]};
    const out = {analysis:{detections:[],deploymentContext:null,sourceFacts:{filePath:file,methods:[changed]}},memory:{schemaVersion:1,decisions:[decision]},verificationResults:[]};
    const [job] = planSemanticReviews(out,"/p",file).jobs;
    assert.ok(!job.evidence.some(f => f.kind !== "current" && f.text.startsWith("Call context")));
    assert.ok(!job.evidence.some(f => f.kind === "delta" && f.text.startsWith("Call context changed")));
});

test("intent classification and operation extraction", () => {
    assert.deepEqual(classifyIntent("Each request must invoke payments.refund at most once.").slice(0,1), ["CARDINALITY"]);
    assert.ok(classifyIntent("events.publish must not run before payments.refund completes normally").includes("ORDERING"));
    assert.ok(classifyIntent("must not call payments.refund unless approved").includes("GUARD"));
    assert.deepEqual(intentOperations("call payments.refund then events.publish, not 3.5"), ["payments.refund","events.publish"]);
});

test("captured baselines now include control-context facts", () => {
    const m = method(guarded), file="/p/R.java";
    const b = captureSemanticBaseline({detections:[],deploymentContext:null,sourceFacts:{filePath:file,methods:[m]}}, file, m.symbol);
    assert.ok(b.facts.some(f => f === "Call context: payments.refund · if-then(cond: approved)"));
});

test("nested conditional return is not a guaranteed early-exit guard", () => {
    const shape = [
        "BlockStmt","  IfStmt","    NameExpr","      SimpleName: denied","    BlockStmt",
        "      IfStmt","        NameExpr","          SimpleName: dryRun","        ReturnStmt",
        ...unguarded.slice(1)
    ];
    const facts=controlContextFacts(shape,true);
    assert.ok(facts.includes("Call context: payments.refund · no enclosing context observed"));
    assert.ok(!facts.some(f=>f.includes("after-early-exit")));
});

test("truncated, malformed or mismatched shape does not invent a context delta", () => {
    assert.deepEqual(controlContextFacts(guarded,false),[CONTEXT_PARTIAL]);
    assert.deepEqual(controlContextFacts(["BlockStmt","      MethodCallExpr"],true),[CONTEXT_PARTIAL]);
    assert.deepEqual(controlContextFacts(guarded,true,["payments.other"]),[CONTEXT_PARTIAL]);
    const before=semanticFacts(method(guarded));
    const current=semanticFacts({...method(unguarded),semanticShapeComplete:false});
    const changes=compareFacts(before,current,"payments.refund requires approval");
    assert.ok(![...changes.added,...changes.removed,...changes.delta.map(f=>f.text)].some(f=>f.startsWith("Call context")));
});

test("a bounded missing count is not zero; complete totals permit lexical zero", () => {
    assert.deepEqual(deltaFacts(["Call occurrences: a.x = 1"],["Call occurrences: b.y = 1"],"a.x"),[]);
    const d=deltaFacts(["Call occurrences: a.x = 1","Total observed call occurrences: 1"],
        ["Call occurrences: b.y = 1","Total observed call occurrences: 1"],"a.x");
    assert.ok(d.includes("Call count changed: a.x 1 → 0"));
});

test("exclusive branches and changed context multiplicity remain distinct", () => {
    const both = [...guarded, ...guarded.slice(4)];
    // Add an else block sibling of then (same indentation as the then).
    const facts=controlContextFacts(both,true);
    assert.ok(facts.some(f=>f.includes("if-then(cond: approved)")));
    assert.ok(facts.some(f=>f.includes("if-else(cond: approved)")));
    const a=["Call context: a.x · loop ×2",CONTEXT_COMPLETE];
    const b=["Call context: a.x · loop",CONTEXT_COMPLETE];
    assert.ok(deltaFacts(a,b,"a.x").some(f=>f.includes("loop ×2 → loop")));
});
