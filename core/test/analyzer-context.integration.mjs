// Opt-in integration test (uses actual JavaParser via Maven; no AI).
// From core/: npm run build && node --test test/analyzer-context.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AnalyzerClient } from "../dist/analyzer/AnalyzerClient.js";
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
