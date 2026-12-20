// Opt-in integration test (uses actual JavaParser via Maven; no AI).
// From core/: npm run build && node --test test/analyzer-context.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnalyzerClient } from "../dist/analyzer/AnalyzerClient.js";
import { DecisionStore } from "../dist/memory/DecisionStore.js";
import { semanticFacts } from "../dist/semantic/SemanticEvidence.js";
import { deltaFacts } from "../dist/semantic/DeltaFacts.js";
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
