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
import { runGrounded, checkRule, rulePreviews } from "../dist/semantic/AnalysisSandbox.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { SemanticReviewService } from "../dist/semantic/SemanticReviewService.js";
import { FollowUpInvestigator } from "../dist/semantic/FollowUpInvestigation.js";
import { CASES } from "../eval/cases.mjs";
import { plan as planCase, prepare, runCase, summarize } from "../eval/evaluate.mjs";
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
            if (name !== "cleanup") assert.ok(f.includes('Business: Invocation: payments.refund("PRIVATE_VALUE")') || f.some(text => text.startsWith('Business: Invocation: payments.refund("PRIVATE_VALUE") [inside')),JSON.stringify(f));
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
    assert.deepEqual({kind:run.kind,result:run.result},{kind:"found",result:{answer:"No longer written: Status",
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

test("hidden-dependency-demo: a guessed conflict is checked against what ArchiveJob really selects", {timeout:180000}, async () => {
    const root = await mkdtemp(path.join(tmpdir(),"devrecall-hidden-"));
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const edit = async (name,from,to) => {
        const file = path.join(root,name);
        await writeFile(file,(await readFile(file,"utf8")).replace(from,to));
    };
    // The model never writes working code here; the second review follows the facts it is given.
    const run = async () => {
        const file = path.join(root,"OrderCloser.java");
        const output = {...await client.analyze(file,root),memory:await new DecisionStore(root).load()};
        const index = new DependencyIndex(root,(await client.indexProject(root)).sources);
        const [job] = planSemanticReviews(output,root,file).jobs;
        let reviews = 0;
        const provider = {generate:async (prompt,schema) => {
            if (schema.properties.enough) return {enough:true,missing:"",questions:[]};
            const facts = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts, ids = Object.keys(facts);
            const first = ++reviews === 1;
            const reader = ids.find(id => /ArchiveJob.*Guard: order\.getPhase\(\)/.test(facts[id]));
            const agrees = reader && facts[reader].includes("SETTLED");
            const pick = letter => ids.find(id => id.replace(/^J1\./,"").startsWith(letter));
            return {results:[{reviewId:"J1",decisionId:job.decision.id,confidence:"high",needsOtherCode:"no",changeAffectsTopic:"yes",requirementTopic:"t",
                status:first || (reader && !agrees) ? "potential-conflict" : reader ? "no-conflict-observed" : "insufficient-evidence",
                evidenceIds:first ? [pick("C"),pick("D")] : [pick("C"),pick("D"),reader],explanation:"x",consequence:"y"}]};
        }};
        const [outcome] = await Array.fromAsync(new SemanticReviewService(provider,{index,isCurrent:async () => true}).reviewWithRecovery([job]));
        return {job,result:outcome.result};
    };
    try {
        await cp(fileURLToPath(new URL("../../examples/hidden-dependency-demo/",import.meta.url)),root,{recursive:true});
        await edit("OrderCloser.java",/OrderPhase\.\w+/,"OrderPhase.SETTLED");
        await edit("ArchiveJob.java",/OrderPhase\.\w+/,"OrderPhase.CLOSED");
        const broken = await run();
        assert.ok(broken.job.evidence.some(f => f.kind === "delta" && f.text ===
            "Statement changed: was order.setPhase(OrderPhase.CLOSED) in the recorded version, now order.setPhase(OrderPhase.SETTLED) in the current version"),
            JSON.stringify(broken.job.evidence.filter(f => f.kind === "delta")));
        assert.equal(broken.result.status,"POTENTIAL_CONFLICT");
        assert.ok(broken.result.evidence.some(f => /ArchiveJob.*OrderPhase\.CLOSED/.test(f.text)));
        await edit("ArchiveJob.java","OrderPhase.CLOSED","OrderPhase.SETTLED");
        assert.equal((await run()).result.status,"NO_CONFLICT_OBSERVED","The job now selects the new phase");
    } finally { await rm(root,{recursive:true,force:true}); }
});

test("hidden-dependency-demo: the model's real function finds nothing, and the correction names ArchiveJob", {timeout:180000}, async () => {
    const root = fileURLToPath(new URL("../../examples/hidden-dependency-demo/",import.meta.url));
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const index = new DependencyIndex(root,(await client.indexProject(root)).sources);
    const key = "demo.Order#phase";
    assert.ok(index.dataUsers(key,"read").some(entry => entry.method.symbol === "demo.ArchiveJob#archiveFinishedOrders()"),
        "A property read through a loop variable is known");
    const code = `function analyze(data, params) {
        const archiveJobMethods = data.methods.filter(m => m.name.includes('archive') && m.calls.some(c => c.name === 'save'));
        const findings = archiveJobMethods.map(m => {
          const phaseReads = nodes(m.tree, 'BinaryExpr').filter(node => names(node.children[0]).includes(params.property));
          return m.owner + '#' + m.name + ': ' + phaseReads.map(node => code(node)).join('; ');
        });
        return {answer: 'Methods in the archive job that read the phase', findings: findings};
      }`;
    // What the correction asks for: select by reads, report the condition.
    const corrected = `function analyze(data, params) {
        const readers = data.methods.filter(m => m.reads.includes(params.property) && m.tree);
        return {answer: 'Conditions on ' + params.property, findings: readers.flatMap(m => nodes(m.tree, 'IfStmt').map(n => m.owner + '#' + m.name + ': ' + code(n.children[0])))};
      }`;
    const ask = body => ({enough:false,missing:"what the archive job expects",questions:[{question:"What does the archive job expect?",check:"code",
        call:"none",assume:[],name:"archive-phase",params:[{name:"property",value:key}],code:body}]});
    const memory = await new DecisionStore(root).load();
    const evidence = [{id:"C1",kind:"current",text:"Data access: WRITE demo.Order#phase (accessor-candidate) · order.setPhase(OrderPhase.SETTLED)"},
        {id:"R1",kind:"removed",text:"Data access: WRITE demo.Order#phase (accessor-candidate) · order.setPhase(OrderPhase.CLOSED)"}];
    const job = {decision:memory.decisions[0],key:"k",snapshotKey:"s",baselineKind:"recorded-method-facts",evidence,hasVisibleChange:true};
    // Round two of the same run: correct code, but only the getter was known to read the property.
    const getterOnly = `function analyze(data, params) {
        const own = data.methods.filter(m => m.owner === 'demo.Order' && m.reads.includes(params.property));
        return {answer: 'Readers', findings: own.map(m => m.owner + '#' + m.name + ': phase')};
      }`;
    const phrase = `function analyze(data, params) {
        const m1 = data.methods.filter(m => m.name.includes(params.property));
        return {answer: 'x', findings: m1.flatMap(m => nodes(m.tree, 'IfStmt').filter(n => n.children.condition.text)).map(n => code(n))};
      }`;
    const first = ask(code);
    first.questions.push(ask(getterOnly).questions[0],{...ask(phrase).questions[0],params:[{name:"property",value:"nightly archive job"}]});
    const prompts = [], replies = [first,ask(corrected)];
    const provider = {generate:async (prompt,schema) => {
        if (schema.properties.enough) { prompts.push(prompt); return replies.shift(); }
        return {results:[{reviewId:"J1",decisionId:job.decision.id,confidence:"high",status:"potential-conflict",evidenceIds:["C1","R1"].map(id =>
            prompts.length ? id : "J1." + id),needsOtherCode:"no",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y"}]};
    }};
    const [outcome] = await Array.fromAsync(new SemanticReviewService(provider,{index,isCurrent:async () => true}).reviewWithRecovery([job]));
    assert.match(prompts[1],/m\.calls holds strings/);
    assert.match(prompts[1],/names\(\) returns single identifiers/);
    assert.match(prompts[1],/that read demo\.Order#phase: demo\.ArchiveJob#archiveFinishedOrders/);
    assert.match(prompts[1],/only found the property's own getter/);
    assert.match(prompts[1],/No identifier contains a phrase such as/);
    assert.match(prompts[0],/"namedInRequirement":\["demo\.ArchiveJob#archiveFinishedOrders"\]/);
    const steps = outcome.result.followUp.filter(step => step.check?.kind === "code");
    assert.match(steps.at(-1).outcome,/ArchiveJob#archiveFinishedOrders: order\.getPhase\(\) == OrderPhase\.(CLOSED|SETTLED)/);
});

test("hidden-dependency-demo: the archive conflict is settled whatever form the second reply takes", {timeout:180000}, async () => {
    const root = await mkdtemp(path.join(tmpdir(),"devrecall-settle-"));
    const client = new AnalyzerClient(fileURLToPath(new URL("../../analyzer/",import.meta.url)));
    const set = async (name,phase) => {
        const file = path.join(root,name);
        await writeFile(file,(await readFile(file,"utf8")).replace(/OrderPhase\.\w+/,"OrderPhase." + phase));
    };
    try {
        await cp(fileURLToPath(new URL("../../examples/hidden-dependency-demo/",import.meta.url)),root,{recursive:true});
        await set("OrderCloser.java","SETTLED");
        for (const [phase,mark] of [["CLOSED","stops running"],["SETTLED","works with the current code"]]) {
            await set("ArchiveJob.java",phase);
            const file = path.join(root,"OrderCloser.java");
            const output = {...await client.analyze(file,root),memory:await new DecisionStore(root).load()};
            const index = new DependencyIndex(root,(await client.indexProject(root)).sources);
            const [job] = planSemanticReviews(output,root,file).jobs;
            const settle = async (second,first = "potential-conflict") => {
                let reviews = 0; const log = [];
                const provider = {generate:async (prompt,schema) => {
                    if (schema.properties.enough) return {enough:true,missing:"",questions:[]};
                    const row = {reviewId:"J1",decisionId:job.decision.id,confidence:"high",needsOtherCode:"yes",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y"};
                    if (++reviews === 1) return {results:[{...row,status:first,evidenceIds:["J1.C1","J1.R1"]}]};
                    if (second instanceof Error) throw second;
                    assert.ok(prompt.includes(`(${mark})`));
                    return {results:[{...row,...second}]};
                }};
                const [outcome] = await Array.fromAsync(new SemanticReviewService(provider,{index,isCurrent:async () => true,onStep:step => log.push(step.outcome)})
                    .reviewWithRecovery([job]));
                assert.ok(log.some(line => line.includes("DevRecall looked it up itself")));
                return outcome.result;
            };
            const conflict = ids => ({status:"potential-conflict",evidenceIds:ids}), clear = ids => ({status:"no-conflict-observed",evidenceIds:ids});
            const undecided = {status:"insufficient-evidence",evidenceIds:[]};
            if (phase === "CLOSED") {
                for (const reply of [conflict(["Q1","D1"]),conflict(["Q1","A1","R1"]),conflict(["Q1"]),{...conflict(["Q1","C1","D1"]),confidence:"medium"},undecided,clear(["Q1"]),new Error("timeout")]) {
                    const result = await settle(reply);
                    assert.equal(result.status,"POTENTIAL_CONFLICT",JSON.stringify(reply));
                }
                assert.equal((await settle(clear(["Q1"]),"no-conflict-observed")).needsReview,true,"Never a quiet no conflict");
            } else {
                for (const reply of [clear(["Q1"]),clear(["P1"]),clear(["D1"])]) assert.equal((await settle(reply)).status,"NO_CONFLICT_OBSERVED",JSON.stringify(reply));
                const open = await settle(undecided);
                assert.equal(open.needsReview,true);
                assert.match(open.explanation,/second review of demo\.ArchiveJob was not conclusive/);
            }
        }
    } finally { await rm(root,{recursive:true,force:true}); }
});

// Held-out cases are left out on purpose: they only count if nothing is adjusted to them.
test("evaluation cases: rewrites behave the same, broken and hidden changes are never called the same", {timeout:180000}, async () => {
    const entries = await prepare(CASES.filter(item => item.set !== "held-out"));
    const checks = new Map();
    for (const entry of entries) {
        const {jobs,index} = planCase(entry);
        if (jobs.length) checks.set(entry.item.id,await new FollowUpInvestigator({},{index}).compare(jobs[0]));
    }
    const same = ["discount-named-steps","loan-early-return","ship-guard-extracted","withdrawal-limit-moved","paging-mapping-extracted","page-size-check-extracted","commission-if-instead","approve-check-inverted-form","senior-age-inverted-form","late-fee-limit-same-price","booking-check-first-named","late-fee-inverted-form","comment-guard-rewritten","export-message-reworded"];
    for (const [id,check] of checks) assert.equal(check.equivalent,same.includes(id),id + ": " + check.text);
    // What ends a review without asking again must never apply to a real conflict.
    for (const entry of entries.filter(item => item.item.expect === "conflict")) {
        const check = checks.get(entry.item.id);
        assert.ok(!check?.settled && !check?.onlyAdded,entry.item.id);
    }
    assert.equal(checks.get("comment-guard-rewritten").settled,true);
    assert.match(checks.get("account-closing-logged").onlyAdded,/same order\. It only makes additional calls: journal\.write\(account\)/);
    assert.match(checks.get("discount-before-tax").text,/returns 400, the current version returns 480/);
    // Only a value changed: in the method, in a constant beside it, in a constant elsewhere, in a text.
    assert.match(checks.get("maximum-discount-raised").text,/with percent = \d+.*the recorded version throws IllegalArgumentException, the current version returns/);
    assert.match(checks.get("page-size-raised").text,/request\.getLimit\(\) = \d+.*the recorded version returns Response\.badRequest\(\)/);
    assert.match(checks.get("retry-limit-elsewhere").text,/the recorded version returns false, the current version returns true/);
    assert.match(checks.get("export-role-replaced").text,/user\.getRole\(\) = "(ADMIN|VIEWER)"/);
    const query = planCase(entries.find(entry => entry.item.id === "query-loses-owner")).jobs[0];
    assert.ok(query.evidence.some(fact => fact.kind === "delta" && /^Annotation changed: Query was .*where n\.owner = :owner.* now /.test(fact.text)));
    assert.match(checks.get("withdrawal-limit-skipped").text,/throws LimitExceededException/);

    // The command itself, with scripted replies: generated code tests the rule by running both versions.
    const code = `function analyze(data, params) {
        const input = {price: 100, discount: 20, taxRate: 2}, old = run(data.before, input), now = run(data.after, input);
        return {answer: "Discount before tax", findings: old.returned === now.returned ? [] : ["total: was " + old.returned + ", now " + now.returned]};
    }`;
    const reply = async (prompt,schema) => {
        if (schema.properties.enough) return {enough:false,missing:"the totals",questions:[{question:"Is the discount still first?",check:"code",call:"none",assume:[],name:"totals",params:[],code}]};
        const second = "changeAffectsTopic" in schema.properties.results.items.properties, input = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
        const ids = Object.keys(input.facts), pick = letter => ids.find(id => id.replace(/^J1\./,"").startsWith(letter));
        const conflict = second && Boolean(pick("G"));
        return {results:[{reviewId:"J1",decisionId:input.decisionId,confidence:"high",needsOtherCode:"no",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y",
            status:conflict ? "potential-conflict" : "no-conflict-observed",evidenceIds:conflict ? [pick("G"),pick("P")] : []}]};
    };
    const byId = id => entries.find(entry => entry.item.id === id);
    const broken = await runCase(byId("discount-before-tax"),{generate:reply}), fine = await runCase(byId("discount-named-steps"),{generate:reply});
    assert.equal(broken.verdict,"correct");
    assert.equal(broken.generatedCode,"used");
    assert.ok(broken.results[0].followUp.some(step => step.outcome.includes("total: was 160, now 180")));
    assert.equal(fine.verdict,"correct");
    assert.equal(fine.calls,1,"A rewrite needs no follow-up");
    const report = summarize([broken,fine]).join("\n");
    assert.match(report,/1 of 1 reported as conflicts, 0 flagged, 0 missed/);
    assert.match(report,/1 of 1 without a warning, 0 false warnings/);
});

test("needs-code cases: the change looks the same, only a function tells broken from harmless", {timeout:180000}, async () => {
    const entries = await prepare(CASES.filter(item => item.set === "needs-code"));
    const seen = new Map();
    for (const entry of entries) {
        const {jobs,index} = planCase(entry);
        assert.equal(jobs.length,1,entry.item.id);
        const {data} = await new FollowUpInvestigator({},{index}).compare(jobs[0]);
        const run = await runGrounded(entry.item.solution,data,entry.item.params);
        assert.notEqual(run.kind,"error",entry.item.id + JSON.stringify(run));
        seen.set(entry.item.id,{facts:jobs[0].evidence.map(fact => fact.text),findings:run.result.findings.join()});
    }
    for (const [broken,harmless] of [["stock-release-forgotten","stock-release-updated"],["reminder-misses-issued","reminder-follows-issued"],["shares-lose-money","shares-both-updated"]]) {
        assert.deepEqual(seen.get(broken).facts,seen.get(harmless).facts,"The first review cannot tell them apart");
        assert.notEqual(seen.get(broken).findings,seen.get(harmless).findings);
    }
    assert.match(seen.get("heavy-order-pays").findings,/total 50, weight 25: fee 12/);
    assert.equal(seen.get("heavy-small-order-pays").findings,"");

    // With code, the second review gets the answer; without it, code is not even offered.
    const provider = item => ({generate:async (prompt,schema) => {
        if (schema.properties.enough) {
            const checks = schema.properties.questions.items.properties.check.enum;
            assert.ok(!prompt.includes(item.solution.slice(0,80)));
            if (checks.includes("code")) assert.match(prompt,/"relatedMethods":\[\{"method":"demo\.ReleaseService#release"/);
            return {enough:!checks.includes("code"),missing:"what the release does",questions:checks.includes("code") ? [{question:"Is the same amount put back?",check:"code",call:"none",assume:[],
                name:"put-back",params:Object.entries(item.params).map(([name,value]) => ({name,value})),code:item.solution}] : []};
        }
        const {facts,decisionId} = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0], id = test => Object.keys(facts).find(key => test(facts[key]));
        const answer = id(text => / puts back /.test(text)), broken = answer && facts[answer].endsWith("different");
        return {results:[{reviewId:"J1",decisionId,confidence:"high",needsOtherCode:"no",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y",
            status:!answer || broken ? "potential-conflict" : "no-conflict-observed",evidenceIds:[answer,id(text => text.startsWith("Statement changed")),id(text => text.startsWith("Business:"))].filter(Boolean)}]};
    }});
    for (const id of ["stock-release-forgotten","stock-release-updated"]) {
        const entry = entries.find(item => item.item.id === id);
        const row = await runCase(entry,provider(entry.item));
        assert.equal(row.verdict,"correct",id + JSON.stringify(row.results));
        assert.equal(row.generatedCode,"used");
        assert.equal((await runCase(entry,provider(entry.item),{withoutCode:true})).functions,0);
    }
});

test("needs-code pairs: one rule per pair tells broken from harmless, and the verdict follows it", {timeout:180000}, async () => {
    const rules = {stock:['other.state["item.getAvailable()"] === values["item.getAvailable()"]',"demo.ReleaseService#release"],reminder:['other.calls.some(c => c.startsWith("mailer.remind"))',"demo.DueSweep#sweep"],
        shares:["result.returned + other.returned === values.price","demo.PlatformFee#amount"],heavy:["values.total < 50 || result.returned === 0","none"]};
    const entries = await prepare(CASES.filter(item => item.set === "needs-code"));
    // Like the real model: a conflict whatever the change, unless it is told what the check showed.
    const provider = ([code,then],prompts) => ({generate:async (prompt,schema) => {
        prompts.push(prompt);
        if (schema.properties.enough) return {enough:false,missing:"whether the rule holds",questions:[{question:"Does it still hold?",check:"rule",call:"none",assume:[],name:"",params:[],then,code}]};
        const {facts,decisionId} = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0], id = test => Object.keys(facts).find(key => test(facts[key]));
        const held = id(text => text.endsWith("(rule holds)")), told = /YOUR PREVIOUS ANSWER WAS REJECTED: you reported a conflict/.test(prompt);
        return {results:[{reviewId:"J1",decisionId,confidence:"high",needsOtherCode:"yes",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y",
            status:told ? "no-conflict-observed" : "potential-conflict",evidenceIds:[told ? held : id(text => text.startsWith("Data access:") || text.startsWith("Business:")),Object.keys(facts).find(key => /(?:^|\.)A\d/.test(key))].filter(Boolean)}]};
    }});
    for (const entry of entries) {
        const prompts = [], row = await runCase(entry,provider(rules[Object.keys(rules).find(name => entry.item.id.startsWith(name))],prompts));
        assert.equal(row.verdict,"correct",entry.item.id + JSON.stringify(row.results));
        const step = row.results[0].followUp.find(item => item.check?.kind === "rule");
        assert.match(step.outcome,entry.item.expect === "conflict" ? /\(rule broken\)$/ : /\(rule holds\)$/,entry.item.id);
    }
});

test("real run: a broken relation cannot be reviewed away, and one that holds clears the harmless twin", {timeout:180000}, async () => {
    const pairs = ["stock-release-forgotten","stock-release-updated","reminder-misses-issued","reminder-follows-issued","shares-lose-money","shares-both-updated","refund-other-state","refund-both-updated"];
    for (const entry of await prepare(CASES.filter(item => pairs.includes(item.id)))) {
        // Like qwen: a conflict at first, then "no conflict" whatever the numbers say; its rule is never usable.
        const answers = second => ({generate:async (prompt,schema) => {
            if (schema.properties.enough) return {enough:false,missing:"m",questions:[]};
            const {facts,decisionId} = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0], pick = letter => Object.keys(facts).find(id => new RegExp("(?:^|\\.)" + letter + "\\d").test(id));
            const followUp = Boolean(schema.properties.results.items.properties.requirementTopic);
            return {results:[{reviewId:"J1",decisionId,confidence:"high",needsOtherCode:"yes",requirementTopic:"t",changeAffectsTopic:"yes",dependentCode:"fits",explanation:"x",consequence:"y",
                status:followUp ? second : "potential-conflict",evidenceIds:[pick("C"),pick("A"),pick("Q")].filter(Boolean)}]};
        }});
        const row = await runCase(entry,answers("no-conflict-observed"),{withoutCode:true});
        assert.equal(row.verdict,"correct",entry.item.id + JSON.stringify(row.results));
        // And the other way round: insisting on a conflict in harmless code never confirms it.
        if (entry.item.expect !== "conflict") assert.equal((await runCase(entry,answers("potential-conflict"),{withoutCode:true})).status,"NEEDS_REVIEW",entry.item.id);
    }
});

test("real run: heavy-small-order-pays is cleared and heavy-order-pays stays a conflict, with and without generated code", {timeout:180000}, async () => {
    for (const entry of await prepare(CASES.filter(item => ["heavy-order-pays","heavy-small-order-pays","page-size-raised","page-size-lowered"].includes(item.id)))) for (const withoutCode of [true,false]) {
        const provider = {generate:async (prompt,schema) => {
            if (schema.properties.enough) return {enough:false,missing:"m",questions:[{question:"Q",check:"rule",call:"none",assume:[],name:"",params:[],then:"none",
                code:entry.item.id.startsWith("heavy-") ? "values.total < 50 || result.returned === 0" : 'values["request.getLimit()"] <= 100 || result.returned === "Response.badRequest()"'}]};
            const {facts,decisionId} = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0], at = test => Object.keys(facts).find(id => test(facts[id],id));
            const limit = at(text => text.endsWith("(limit unaffected)"));
            return {results:[{reviewId:"J1",decisionId,confidence:"high",needsOtherCode:"no",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y",
                status:limit ? "no-conflict-observed" : "potential-conflict",evidenceIds:[limit,at((_,id) => /(?:^|\.)C\d/.test(id)),at((_,id) => /(?:^|\.)[AD]\d/.test(id))].filter(Boolean)}]};
        }};
        const row = await runCase(entry,provider,{withoutCode});
        assert.equal(row.verdict,"correct",entry.item.id + withoutCode + JSON.stringify(row.results));
    }
});

test("real run: an extracted check behaves the same, so the false warning is gone", {timeout:180000}, async () => {
    const [entry] = await prepare(CASES.filter(item => item.id === "page-size-check-extracted")), {jobs,index} = planCase(entry);
    const {comparison,equivalent} = await new FollowUpInvestigator({},{index}).compare(jobs[0]);
    assert.equal(comparison.changed + comparison.expression,0,JSON.stringify(comparison.example));
    assert.equal(equivalent,true);
    // Base64.decode is not TokenCodec.decode.
    assert.ok(!Object.keys(comparison.inputs).some(name => name.includes("Json.parse(Json.parse(")));
});

test("real run: a rewrite that was fully tried is settled, whatever the first review said", {timeout:180000}, async () => {
    for (const id of ["booking-check-first-named","comment-guard-rewritten"]) {
        const [entry] = await prepare(CASES.filter(item => item.id === id)), {jobs:[job],index} = planCase(entry);
        let asked = 0;
        const provider = {generate: async prompt => {
            asked++;
            const facts = Object.keys(JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts);
            return {results:[{reviewId:"J1",decisionId:job.decision.id,status:"potential-conflict",confidence:"high",evidenceIds:["C","D"].map(kind => facts.find(name => new RegExp("(?:^|\\.)" + kind + "\\d").test(name))),
                needsOtherCode:"no",explanation:"The condition changed.",consequence:"Not allowed."}]};
        }};
        const [outcome] = await Array.fromAsync(new SemanticReviewService(provider,{index}).reviewWithRecovery([job]));
        assert.equal(outcome.result?.status,"NO_CONFLICT_OBSERVED",id + " " + outcome.failure);
        assert.match(outcome.result.explanation,/written differently but does the same.*Every condition was tried both ways/);
        assert.equal(asked,1);
    }
});

test("real run: a claim that a call was removed is dropped when it still happens and the rule holds", {timeout:180000}, async () => {
    const rule = "result.calls.indexOf('exporter.export(account)') < result.calls.indexOf('accounts.delete(account)')";
    const cases = CASES.filter(item => ["account-closing-logged","comment-guard-rewritten"].includes(item.id));
    const review = async (entry,requireAnalysis,code,explanation) => {
        const {jobs:[job],index} = planCase(entry), provider = {generate: async (prompt,schema) => {
            if (schema.properties.enough) return {enough:false,missing:"the order",questions:[{question:"Is it exported first?",check:"rule",call:"none",assume:[],name:"",params:[],then:"none",code}]};
            const facts = Object.keys(JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts);
            return {results:[{reviewId:"J1",decisionId:job.decision.id,status:"potential-conflict",confidence:"high",
                evidenceIds:["C","D","P"].flatMap(kind => facts.find(name => new RegExp("(?:^|\\.)" + kind + "\\d").test(name)) ?? []),
                needsOtherCode:"no",requirementTopic:"closing",changeAffectsTopic:"yes",explanation,consequence:"Data is lost."}]};
        }};
        const [outcome] = await Array.fromAsync(new SemanticReviewService(provider,{index,requireAnalysis}).reviewWithRecovery([job]));
        return outcome.result ?? {status:outcome.failure};
    };
    const [guard,closing] = (await prepare(cases)).sort((a,b) => b.item.id.localeCompare(a.item.id));
    const removed = "The current version removed the call to 'accounts.delete(account)' and only includes 'journal.write(account)'.";
    for (const always of [false,true]) {
        assert.equal((await review(closing,always,rule,removed)).status,"NO_CONFLICT_OBSERVED","always writing code: " + always);
        assert.equal((await review(guard,always,rule,"The condition changed.")).status,"NO_CONFLICT_OBSERVED","always writing code: " + always);
    }
    // No rule could be tested: the claim is wrong, but nothing shows that the requirement holds.
    const open = await review(closing,false,"values.nothing === 1",removed);
    assert.deepEqual([open.status,open.needsReview],["UNKNOWN",true]);
    assert.match(open.explanation,/every call of the recorded version still happens/);
    // An objection to the added call itself is not refuted by this.
    const added = await review(closing,false,rule,"The journal now receives account data, which the requirement does not allow.");
    assert.notEqual(added.status,"NO_CONFLICT_OBSERVED");
});

test("without a usable rule, the review still sees the stock before and after both methods", {timeout:180000}, async () => {
    const entries = await prepare(CASES.filter(item => item.id.startsWith("stock-release")));
    for (const withoutCode of [true,false]) for (const entry of entries) {
        // Judges only by the run it is shown, and never writes a rule that can be used.
        const provider = {generate:async (prompt,schema) => {
            if (schema.properties.enough) return {enough:withoutCode,missing:"",questions:withoutCode ? [] : [{question:"Q",check:"rule",call:"none",assume:[],name:"",params:[],then:"none",code:"values.stock === 1"}]};
            const {facts,decisionId} = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0], ids = Object.keys(facts), at = test => ids.find(id => test(facts[id]));
            const run = at(text => /\(relation (?:holds|broken)\)$/.test(text)), start = /item\.getAvailable\(\) = (\d+)/.exec(facts[run] ?? "")?.[1], end = /item\.setAvailable\((\d+)\) \(relation/.exec(facts[run] ?? "")?.[1];
            return {results:[{reviewId:"J1",decisionId,confidence:"high",needsOtherCode:"yes",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y",
                status:run && start === end ? "no-conflict-observed" : "potential-conflict",evidenceIds:[at(text => text.startsWith("Business:")),at(text => text.startsWith("Statement changed")),run].filter(Boolean)}]};
        }};
        const row = await runCase(entry,provider,{withoutCode});
        assert.equal(row.verdict,"correct",entry.item.id + JSON.stringify(row.results));
    }
});

test("a rule that only repeats the old calculation is refused when another method uses the value", {timeout:180000}, async () => {
    const [entry] = await prepare(CASES.filter(item => item.id === "stock-release-updated")), {jobs,index} = planCase(entry);
    const {data} = await new FollowUpInvestigator({},{index}).compare(jobs[0]);
    const old = await checkRule('result.state["item.getAvailable()"] === values["item.getAvailable()"] - values.quantity',data);
    assert.match(old.why,/repeats what the recorded version did.*demo\.ReleaseService#release/);
    // The way the real model writes Java names in JavaScript.
    assert.equal((await checkRule("return other.state.item.getAvailable() == values.item.getAvailable();",data,"demo.ReleaseService#release")).kind,"holds");
    const [,shown] = await rulePreviews(data,[undefined,"demo.ReleaseService#release"]);
    assert.equal(shown.other.state["item.getAvailable()"],shown.values["item.getAvailable()"]);
});

test("real run: refund-both-updated states what the job does now, and a contradicting conflict is questioned once", {timeout:180000}, async () => {
    const [both,broken] = await prepare(CASES.filter(item => ["refund-both-updated","refund-other-state"].includes(item.id)).sort((a,b) => a.id < b.id ? -1 : 1));
    const run = async (entry,verdicts) => {
        const prompts = [];
        const provider = {generate:async (prompt,schema) => {
            if (schema.properties.enough) return {enough:true,missing:"",questions:[]};
            if (schema.properties.statements) return {statements:[]};
            prompts.push(prompt);
            const {facts,decisionId} = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
            const pick = letter => Object.keys(facts).find(id => id.replace(/^J1\./,"").startsWith(letter));
            const status = verdicts[Math.min(prompts.length,verdicts.length) - 1];
            return {results:[{reviewId:"J1",decisionId,confidence:"high",needsOtherCode:"no",requirementTopic:"t",changeAffectsTopic:"yes",explanation:"x",consequence:"y",
                status,evidenceIds:[pick("C"),pick("D"),pick("P")].filter(Boolean)}]};
        }};
        return {row:await runCase(entry,provider),prompts};
    };
    const C = "potential-conflict", N = "no-conflict-observed";
    const corrected = await run(both,[C,C,N]);
    assert.equal(corrected.row.verdict,"correct",JSON.stringify(corrected.row.results));
    const text = corrected.prompts[1];
    assert.match(text,/the value written now, PaymentState\.VOIDED, passes this condition, so it can run \(works with the current code\)/);
    assert.doesNotMatch(text,/recorded value PaymentState\.CANCELLED it does not run/);
    assert.match(corrected.prompts[2],/REJECTED: you reported a conflict, but the executed check P\d/);
    const insisted = await run(both,[C]);
    assert.equal(insisted.row.status,"NEEDS_REVIEW","Computed evidence speaks against it, so it is shown as open; it is not asked forever");
    assert.equal(insisted.prompts.length,3);
    const real = await run(broken,[C]);
    assert.equal(real.row.verdict,"correct");
    assert.equal(real.prompts.length,2,"A real break is not questioned");
});

test("a change against a decision works alike for many kinds of rules", {timeout:240000}, async () => {
    const {FLOW_CASES}=await import("../eval/flow-cases.mjs"), {outsideTheChange, captureSemanticBaseline}=await import("../dist/semantic/SemanticEvidence.js");
    const {changeSubject}=await import("../dist/semantic/DeltaFacts.js"), {AgenticDiscoveryService}=await import("../dist/api.js"), {methodFingerprint}=await import("../dist/discovery/DiscoveryEvidence.js");
    const prepared=await prepare(FLOW_CASES.flatMap(item=>[item,...(item.alt ? [{...item,id:item.id+"-alt",edits:item.alt}] : [])]));
    // The first version with one more call at the start of the method.
    const more=await prepare(FLOW_CASES.map(item=>{
        const [name,methodName]=item.rules.find(([at])=>at.startsWith(item.edits[0][0]+"#"))[0].split("#"), head=new RegExp(`public [\\w<>]+ ${methodName}\\(.*\\{`).exec(item.files[name+".java"])[0];
        return {...item,edits:[[name,head,head+"\n        metrics.count();"]]};
    }));
    // Blames every decision it is shown, as a small model does.
    const blame={generate:async(prompt,{properties})=>!properties.results ? {enough:true,missing:"",questions:[],decisions:[]} : {results:JSON.parse(prompt.slice(prompt.lastIndexOf('{"reviews"')).split("\n")[0]).reviews.map(({reviewId,decisionId,facts,intent})=>({
        reviewId,decisionId,...(properties.results.items.properties.needsOtherCode ? {needsOtherCode:"no"} : {requirementTopic:"x",changeAffectsTopic:"yes",dependentCode:"not-shown"}),status:"potential-conflict",confidence:"high",
        evidenceIds:["D","C","R"].flatMap(kind=>Object.keys(facts).find(id=>new RegExp(`\\.${kind}\\d`).test(id)) ?? []),explanation:"Different now: "+(intent.match(/[\w$]+(?:\.[\w$]+)+/g) ?? []).join(", "),consequence:"People are harmed."}))}};
    for (const item of FLOW_CASES) {
        const {root,old,now}=prepared.find(entry=>entry.item===item), alt=prepared.find(entry=>entry.item.id===item.id+"-alt");
        const output=(source,decisions)=>({analysis:{detections:[],deploymentContext:null,sourceFacts:source},memory:{schemaVersion:1,decisions},verificationResults:[]});
        for (const sources of [old,...(alt ? [alt.now.map(source=>({...source,filePath:source.filePath.replace(alt.root,root)}))] : [])]) {
            const recorded=new DependencyIndex(root,sources), changed=path.join(root,item.edits[0][0]+".java");
            const decisions=item.rules.map(([at,requirement],i)=>{
                const [name,methodName]=at.split("#"), file=path.join(root,name+".java"), source=sources.find(entry=>entry.filePath===file), method=source.methods.find(entry=>entry.methodName===methodName);
                const dataKeys=[...new Set((method.dataAccesses ?? []).map(access=>access.key).filter(key=>key && new RegExp(`\\b(?:get|is|has|set)${key.split("#")[1]}\\b`,"i").test(requirement)))];
                const decision={id:"DEC-"+(i+1),category:"x",title:requirement,reason:requirement,requirement,consequence:"Lost.",condition:null,status:"accepted",...(dataKeys.length ? {dataKeys} : {}),
                    source:{file:name+".java",symbol:method.symbol,fingerprint:methodFingerprint(method),patternId:"AI_DISCOVERED_CONCERN"},semanticBaseline:captureSemanticBaseline(output(source).analysis,file,method.symbol)};
                return {...decision,dependencies:[...recorded.captureData(decision),...recorded.capture(name+".java",method.symbol)]};
            });
            const source=now.find(entry=>entry.filePath===changed), index=new DependencyIndex(root,now), saved=output(source,decisions);
            const jobs=[...planSemanticReviews(saved,root,changed).jobs,...planDependencyReviews(saved,index,changed).jobs], outside=outsideTheChange(jobs);
            for (const [i,[,rule,breaks]] of item.rules.entries()) {
                const own=jobs.filter(job=>job.decision.id==="DEC-"+(i+1)), label=item.id+": "+rule;
                if (breaks!==1) { if (breaks===0) assert.ok(own.every(job=>outside.has(job)),"needless review, "+label); continue; }
                assert.ok(own.length && own.every(job=>!outside.has(job)),"left out, "+label);
                for (const job of own) for await (const {result,failure} of new SemanticReviewService(blame,{index,isCurrent:async()=>true,isFresh:async()=>true}).reviewWithRecovery([job])) {
                    assert.ok(result?.status==="POTENTIAL_CONFLICT" || result?.needsReview,(failure ?? result.status)+", "+label);
                    if (item.head && sources===old) assert.equal(result.headline,item.head,label);
                }
            }
            // Changed back, perhaps to another way of writing it: nothing is asked.
            const first=old.find(entry=>entry.filePath===changed), method=first.methods.find(entry=>item.rules.some(([at])=>at===item.edits[0][0]+"#"+entry.methodName));
            const service=new AgenticDiscoveryService(blame,{index:new DependencyIndex(root,old),isFresh:async()=>true,probe:{before:source,conflicting:new Set(),isCurrent:async()=>true,onStep(){}}});
            assert.deepEqual((await service.generate(output({...first,methods:[method]},decisions),root,[],[],3)).map(question=>question.question.question),[],item.id);
            // Changed back, but with something new in it: that is asked about, and not whether the decision still holds.
            const extended=more.find(entry=>entry.item.id===item.id), grown=extended.now.find(entry=>entry.filePath.endsWith("/"+item.edits[0][0]+".java")), added={...grown,filePath:changed};
            const asked=await new AgenticDiscoveryService(blame,{index:new DependencyIndex(root,[...old.filter(entry=>entry!==first),added]),isFresh:async()=>true,probe:{before:source,conflicting:new Set(),isCurrent:async()=>true,onStep(){}}})
                .generate(output({...added,methods:added.methods.filter(entry=>entry.symbol===method.symbol)},decisions),root,[],[],3);
            assert.ok(asked.length===1 && asked[0].question.question.includes("metrics.count"),item.id+": "+JSON.stringify(asked.map(question=>question.question.question)));
        }
    }
    // An annotation the analyzer cannot resolve is part of the behavior.
    assert.equal(changeSubject(["Unresolved annotation: Transactional"],[]).unchanged,false);
});

test("real run: a rule about a local list and a report that may be missing is tested, not thrown away", {timeout:120000}, async () => {
    const {checkRule}=await import("../dist/semantic/AnalysisSandbox.js"), {analysisData}=await import("../dist/semantic/AnalysisData.js");
    const block=(guard,name)=>`        if (${guard}) {\n            awards.add(ActionType.${name});\n        }\n`, up="report.getFood() > earlier.getFood()", filled=block(up,"FRIDGE_FILLED"), dirty=block('!earlier.getCondition().equals("dirty") && report.getCondition().equals("dirty")',"REPORTED_DIRTY");
    const body=`package demo;\n\npublic class Rules {\n    public List<ActionType> awards(Report report, Report earlier) {\n        List<ActionType> awards = new ArrayList<>();\n        if (earlier == null) {\n            awards.add(ActionType.FRIDGE_REPORT);\n            return awards;\n        }\n${filled}${dirty}        awards.add(ActionType.FRIDGE_REPORT);\n        return awards;\n    }\n}\n`;
    const report={"Report.java":"package demo;\n\npublic class Report {\n    private int food;\n    private String condition;\n\n    public int getFood() {\n        return food;\n    }\n\n    public String getCondition() {\n        return condition;\n    }\n}\n"};
    const item=(id,edits)=>({id,set:"questions",expect:"harmless",kind:"question",evidence:"changed method",at:["Rules","awards"],requirement:"Rules#awards must reward ActionType.FRIDGE_FILLED only if "+up,files:{...report,"Rules.java":body},edits:[["Rules",...edits]]});
    const entries=await prepare([item("dirty-block-deleted",[dirty,""]),item("food-reward-deleted",[filled,""]),item("food-rule-widened",[up,"report.getFood() > 0"])]);
    const more=`values["report.getFood()"] > values["earlier.getFood()"]`, reward=`result.calls.includes("awards.add(ActionType.FRIDGE_FILLED)")`;
    const outcome=async(entry,rule)=>{ const {jobs,index}=planCase(entry); return (await checkRule(rule,await analysisData(jobs[0],index))); };
    for (const rule of [`${more} ? ${reward} : true`,`${more} ? true : !${reward}`]) assert.equal((await outcome(entries[0],rule)).kind,"holds",rule);
    assert.equal((await outcome(entries[1],`${more} ? ${reward} : true`)).kind,"broken");
    assert.equal((await outcome(entries[2],`${more} ? true : !${reward}`)).kind,"broken");
    // Another call on the same list is another call.
    assert.equal((await outcome(entries[0],`${more} ? result.calls.includes("awards.add(ActionType.OTHER)") : true`)).kind,"unusable");
});
