// Opt-in integration test (uses actual JavaParser via Maven; no AI).
// From core/: npm run build && node --test test/analyzer-context.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnalyzerClient } from "../dist/analyzer/AnalyzerClient.js";
import { DecisionStore } from "../dist/memory/DecisionStore.js";
import { semanticFacts } from "../dist/semantic/SemanticEvidence.js";
import { compareFacts, deltaFacts } from "../dist/semantic/DeltaFacts.js";
import { compareExpr } from "../dist/semantic/LogicModel.js";
import { planSemanticReviews } from "../dist/semantic/SemanticEvidence.js";
import { analysisData } from "../dist/semantic/AnalysisData.js";
import { runGrounded } from "../dist/semantic/AnalysisSandbox.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { SemanticReviewService } from "../dist/semantic/SemanticReviewService.js";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { CONTEXT_COMPLETE } from "../dist/semantic/ControlContext.js";

test("actual JavaParser method shapes support guard, loop and handler context", {timeout:180000}, async () => {
    const root=await mkdtemp(path.join(tmpdir(),"devrecall-context-"));
    const file=path.join(root,"Demo.java");
    const client=new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const source = `class Demo {
        void guarded(boolean approved) { if (approved) payments.refund("PRIVATE_VALUE"); }
        void exits(boolean approved) { if (!approved) { return; } payments.refund("PRIVATE_VALUE"); }
        void conditional(boolean ready) { if (ready) payments.refund("PRIVATE_VALUE"); else payments.defer(); }
        void repeats() { while (ready) { payments.refund("PRIVATE_VALUE"); } }
        void cleanup() { try { a.open(); } finally { a.close(); } }
        void nested(boolean denied, boolean dryRun) { if (denied) { if (dryRun) return; } payments.refund("PRIVATE_VALUE"); }
    }`;
    try {
        await writeFile(file,source);
        const initial=await client.analyze(file,root);
        const facts=name=>semanticFacts(initial.analysis.sourceFacts.methods.find(m=>m.methodName===name));
        const checks=[
            ["guarded","Call context: payments.refund · if-then(cond: approved)"],
            ["exits","Call context: payments.refund · after-early-exit(cond: !approved)"],
            ["conditional","Call context: payments.defer · if-else(cond: ready)"],
            ["repeats","Call context: payments.refund · loop"],
            ["cleanup","Call context: a.close · finally"],
            ["nested","Call context: payments.refund · no enclosing context observed"],
        ];
        for(const [name,expected] of checks) {
            const f=facts(name);
            assert.ok(f.includes(CONTEXT_COMPLETE),JSON.stringify({name,f}));
            assert.ok(f.includes(expected),JSON.stringify({name,f,expected}));
            assert.ok(!JSON.stringify(f).includes("PRIVATE_VALUE"));
        }
        await writeFile(file,source.replace('if (approved) payments.refund','payments.refund'));
        const current=await client.analyze(file,root);
        const changed=semanticFacts(current.analysis.sourceFacts.methods.find(m=>m.methodName==="guarded"));
        assert.ok(deltaFacts(facts("guarded"),changed,"payments.refund requires approval")
            .some(f=>f.includes("if-then(cond: approved) → no enclosing context observed")));
    } finally { await rm(root,{recursive:true,force:true}); }
});

// Verify the real TypeScript -> decisions.json -> Java/Jackson -> TypeScript boundary.
// A Java model that does not know about "via" will fail as soon as the analyzer loads memory.
test("Java analyzer round-trips legacy and investigated multi-hop dependencies", {timeout:180000}, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "devrecall-provenance-"));
    const file = path.join(root, "RefundProcessor.java");
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/", import.meta.url)));
    try {
        await writeFile(file, "class RefundProcessor { void refund() {} }");
        const store = new DecisionStore(root);
        const direct = {
            file: "RefundWorkflow.java", symbol: "RefundWorkflow#request()",
            relationship: "investigated:caller", methodFingerprint: "workflow-v1",
            facts: ["Lexical call 1: processor.refund"]
        };
        const indirect = {
            file: "RefundController.java", symbol: "RefundController#request()",
            relationship: "investigated:caller", methodFingerprint: "controller-v1",
            facts: ["Lexical call 1: workflow.request"],
            via: {file: direct.file, symbol: direct.symbol}
        };
        const base = {
            id: "DEC-legacy", category: "authorization", title: "Refund approval",
            reason: "Refunds require approval", requirement: "Refunds require approval",
            source: {file: "RefundProcessor.java", symbol: "RefundProcessor#refund()",
                fingerprint: "processor-v1", patternId: "AI_DISCOVERED_CONCERN"},
            condition: null, consequence: "Unapproved refunds", status: "accepted",
            discoveryOrigin: "ai-discovered", considerationId: "discovery:approval"
        };
        // Save a decision with the pre-existing shape, and a new decision with a via link.
        await store.save({...base, dependencies: [direct]});
        await store.save({...base, id: "DEC-multi-hop", considerationId: "discovery:workflow",
            dependencies: [direct, indirect]});
        const initial = await client.analyze(file, root);
        assert.deepEqual(initial.memory.decisions.find(d => d.id === "DEC-legacy").dependencies, [direct]);
        assert.deepEqual(initial.memory.decisions.find(d => d.id === "DEC-multi-hop").dependencies, [direct, indirect]);
        // Round-trip the actual Java response and verify the TypeScript store retains it.
        await writeFile(path.join(root, "decisions.json"), JSON.stringify(initial.memory));
        const loaded = await store.load();
        assert.deepEqual(loaded.decisions.find(d => d.id === "DEC-multi-hop").dependencies, [direct, indirect]);
        const again = await client.analyze(file, root);
        assert.deepEqual(again.memory.decisions.find(d => d.id === "DEC-multi-hop").dependencies, [direct, indirect]);
    } finally {
        await rm(root, {recursive: true, force: true});
    }
});

// Actual extractor + Jackson boundary, not a synthetic MethodFacts fixture.
test("actual JavaParser links property reads/writes and preserves general logic without literal exposure", {timeout:180000}, async () => {
    const root=await mkdtemp(path.join(tmpdir(),"devrecall-business-"));
    const file=path.join(root,"Policy.java");
    const client=new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    try {
        await writeFile(file,`package demo;
            class Membership { boolean active; boolean isActive(){return active;} void setActive(boolean value){active=value;} }
            class Policy {
                void deactivate(Membership member) { member.setActive(false); }
                boolean allowed(Membership member) { return member.isActive(); }
                double price(double base, double discount, double tax) { return (base-discount)*tax; }
                void privateValue(Membership member) { if(member.isActive()) notify("PRIVATE_VALUE"); }
            }`);
        const result=await client.analyze(file,root);
        const methods=result.analysis.sourceFacts.methods;
        assert.ok(methods.find(m=>m.methodName==="deactivate").dataAccesses.some(a=>a.key==="demo.Membership#active"&&a.mode==="WRITE"));
        assert.ok(methods.find(m=>m.methodName==="allowed").dataAccesses.some(a=>a.key==="demo.Membership#active"&&a.mode==="READ"));
        assert.ok(methods.find(m=>m.methodName==="price").behaviorFacts.some(f=>f.includes("base - discount")));
        assert.ok(!JSON.stringify(methods.map(m=>[m.dataAccesses,m.behaviorFacts])).includes("PRIVATE_VALUE"));
        const store=new DecisionStore(root);
        await store.save({id:"DEC-property",category:"business",title:"Membership access",reason:"Inactive membership cannot access reports",
            source:{file:"Policy.java",symbol:"demo.Policy#allowed(Membership)",patternId:"AI_DISCOVERED_CONCERN",fingerprint:"test"},
            condition:null,status:"accepted",consequence:"Inactive membership access",dataKeys:["demo.Membership#active"]});
        const next=await client.analyze(file,root);
        assert.deepEqual(next.memory.decisions[0].dataKeys,["demo.Membership#active"]);
    } finally {await rm(root,{recursive:true,force:true});}
});

test("changed booleans are compared on real parser output, including in longer methods", {timeout:180000}, async () => {
    const root = await mkdtemp(path.join(tmpdir(),"devrecall-logic-"));
    const file = path.join(root,"Demo.java");
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const filler = Array.from({length:12},(_,i) => `audit.step${i}(orderId, "x");`).join(" ");
    const source = `class Demo {
        void exits(String orderId, boolean approved) { if (!approved) { audit.denied(orderId); return; } payments.refund(orderId); }
        void longer(String orderId, boolean approved) { ${filler} if (approved) { payments.refund(orderId); } }
        void passes(String orderId, boolean approved) { processor.refund(orderId, approved); }
    }`;
    try {
        await writeFile(file,source);
        const factsOf = async () => {
            const output = await client.analyze(file,root);
            return name => semanticFacts(output.analysis.sourceFacts.methods.find(m => m.methodName === name));
        };
        const before = await factsOf();
        assert.ok(before("exits").includes("Reach condition: payments.refund · `approved`"));
        await writeFile(file,source.replace("if (!approved)","if (approved)").replace("if (approved) { payments","if (!approved) { payments")
            .replace("refund(orderId, approved)","refund(orderId, true)"));
        const after = await factsOf();
        for (const name of ["exits","longer"]) {
            const { logic } = compareFacts(before(name),after(name),"payments.refund requires approval");
            const pair = logic.reach.find(item => item.call === "payments.refund");
            assert.equal(compareExpr(pair.before,pair.after).outcome,"changed",name);
        }
        const passed = compareFacts(before("passes"),after("passes"),"processor.refund requires approval");
        assert.ok(passed.delta.some(f => f.text === "Boolean value introduced: argument 2 of processor.refund: true"));
    } finally { await rm(root,{recursive:true,force:true}); }
});

test("generated analysis runs over real project facts and the stored baseline survives Java", {timeout:180000}, async () => {
    const root = fileURLToPath(new URL("../../examples/generated-analysis-demo/",import.meta.url));
    const file = path.join(root,"OrderService.java");
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const output = await client.analyze(file,root);
    const memory = await new DecisionStore(root).load();
    assert.deepEqual(output.memory.decisions[0].semanticBaseline.semanticShape,memory.decisions[0].semanticBaseline.semanticShape);
    const index = new DependencyIndex(root,(await client.indexProject(root)).sources);
    const [job] = planSemanticReviews({...output,memory},root,file).jobs;
    const data = await analysisData(job,index,async () => true);
    assert.ok(data.before.shape && data.after.shape);
    assert.ok(data.methods.some(m => m.name === "findByStatus" && m.shape === null));
    const run = await runGrounded(`function analyze(data, params) {
        const written = v => calls(v && v.tree).filter(c => /^set/.test(c.name)).map(c => c.name.slice(3));
        const dropped = written(data.before).filter(n => !written(data.after).includes(n));
        const findings = data.methods.flatMap(m => calls(m.tree).filter(c => dropped.some(n => c.name === params.prefix + n))
            .map(c => m.owner + "#" + m.name + ": " + code(c.node)));
        return {answer: "No longer written: " + dropped.join(), findings};
    }`,data,{prefix:"findBy"});
    assert.deepEqual(run,{kind:"found",result:{answer:"No longer written: Status",
        findings:["demo.RefundJob#enqueuePending: orders.findByStatus(cancelled)"]}});
});

test("generated analyses can follow a property from its writer to its readers", {timeout:180000}, async () => {
    const root = fileURLToPath(new URL("../../examples/business-intent-demo/",import.meta.url));
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const index = new DependencyIndex(root,(await client.indexProject(root)).sources);
    const writer = index.allMethods().find(m => m.file === "MembershipLifecycle.java" && m.method.dataAccesses.some(a => a.mode === "WRITE"));
    const job = {decision:{reason:"Inactive members have no access",source:{file:writer.file,symbol:writer.method.symbol}},evidence:[]};
    const run = await runGrounded(`function analyze(data, params) {
        const findings = data.methods.filter(m => m.reads.includes(params.property)).map(m => m.owner + "#" + m.name);
        return {answer: "Readers of " + params.property, findings};
    }`,await analysisData(job,index,async () => true),{property:"demo.Membership#active"});
    assert.equal(run.kind,"found");
    assert.ok(run.result.findings.some(f => f.startsWith("demo.ReportAccess#")),JSON.stringify(run));
});

test("business-intent-demo: && to || reaches the download rule, not rules about canReceive itself", {timeout:180000}, async () => {
    const root = await mkdtemp(path.join(tmpdir(),"devrecall-intent-"));
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const plan = async name => {
        const file = path.join(root,name);
        const output = {...await client.analyze(file,root),memory:await new DecisionStore(root).load()};
        const index = new DependencyIndex(root,(await client.indexProject(root)).sources);
        const linked = planDependencyReviews(output,index,file);
        return {direct:planSemanticReviews(output,root,file).jobs,linked:linked.jobs};
    };
    const find = (jobs,id) => jobs.find(job => job.decision.id.startsWith(id));
    try {
        await cp(fileURLToPath(new URL("../../examples/business-intent-demo/",import.meta.url)),root,{recursive:true});
        const file = path.join(root,"ReportAccess.java"), source = await readFile(file,"utf8");
        await writeFile(file,source.replace(/organizationMember (&&|\|\|) member/,"organizationMember || member"));
        const access = await plan("ReportAccess.java");
        const strict = find(access.direct,"DEC-d6ff15b1");
        assert.ok(strict && !strict.outsideScope);
        for (const id of ["DEC-7308f998","DEC-dee728db"]) {
            assert.match(find(access.linked,id).outsideScope,/canReceive.*does not touch.*canDownload.* only reads/);
        }
        // Skipped reviews never reach the model and are not presented as "no conflict".
        const silent = new SemanticReviewService({generate:async () => { throw new Error("must not be asked"); }});
        const [skipped] = await Array.fromAsync(silent.reviewWithRecovery([find(access.linked,"DEC-7308f998")]));
        assert.equal(skipped.result.status,"UNKNOWN");
        assert.equal(skipped.result.needsReview,undefined);

        // The same words as an application-wide rule are still checked everywhere.
        const memoryFile = path.join(root,"decisions.json"), memory = JSON.parse(await readFile(memoryFile,"utf8"));
        const broad = memory.decisions.find(d => d.id.startsWith("DEC-7308f998"));
        broad.requirement = "Inactive members must never pass an eligibility check.";
        await writeFile(memoryFile,JSON.stringify(memory));
        assert.equal(find((await plan("ReportAccess.java")).linked,"DEC-7308f998").outsideScope,undefined);

        // A change to the method itself, or to the property's own class, is still checked.
        const own = path.join(root,"NotificationEligibility.java");
        await writeFile(own,(await readFile(own,"utf8")).replace("&&","||"));
        assert.ok(find((await plan("NotificationEligibility.java")).direct,"DEC-dee728db"));
        const membership = path.join(root,"Membership.java");
        await writeFile(membership,(await readFile(membership,"utf8")).replace("return active;","return !active;"));
        const property = find((await plan("Membership.java")).linked,"DEC-dee728db");
        assert.ok(property && !property.outsideScope);
    } finally { await rm(root,{recursive:true,force:true}); }
});
