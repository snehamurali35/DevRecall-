import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { runAnalysis, runGrounded } from "../dist/semantic/AnalysisSandbox.js";
import { AnalysisToolbox, TOOLBOX_FILE, analysisName, codeHash } from "../dist/semantic/AnalysisToolbox.js";
import { captureSemanticBaseline, planSemanticReviews } from "../dist/semantic/SemanticEvidence.js";
import { SemanticReviewService } from "../dist/semantic/SemanticReviewService.js";

const root = "/project", file = root + "/OrderService.java", symbol = "demo.OrderService#cancel(Order)";
const callShape = (scope, name, ...args) => ["BlockStmt", "  ExpressionStmt", "    MethodCallExpr", "      NameExpr",
    "        SimpleName: " + scope, "      SimpleName: " + name, ...args.flatMap(a => ["      NameExpr", "        SimpleName: " + a])];
const method = (sym, calls, shape, id) => ({ symbol: sym, className: sym.split("#")[0], methodName: sym.split("#")[1].split("(")[0], lineNumber: 3,
    annotations: [], unresolvedAnnotations: [], calls, hasBody: true, statementKinds: [], modifiers: ["public"], returnType: "void",
    bodyFingerprint: "sha256:" + id, semanticShape: shape, semanticShapeComplete: true });
const before = method(symbol, ["order.setStatus"], callShape("order", "setStatus", "CANCELLED"), "before");
const after = method(symbol, ["order.setArchived"], callShape("order", "setArchived", "CANCELLED"), "after");
const reader = method("demo.RefundJob#pending()", ["orders.findByStatus"], callShape("orders", "findByStatus", "CANCELLED"), "reader");
const requirement = "Cancelled orders must be visible to the refund job through their status.";
function makeJob(id = "after") {
    const facts = m => ({ detections: [], deploymentContext: null, sourceFacts: { filePath: file, methods: [m] } });
    const decision = { id: "DEC-status", category: "workflow", title: "Cancelled orders", reason: requirement, requirement,
        source: { file: "OrderService.java", symbol, fingerprint: methodFingerprint(before), patternId: "AI_DISCOVERED_CONCERN" },
        condition: null, consequence: "Refunds are missed", status: "accepted", semanticBaseline: captureSemanticBaseline(facts(before), file, symbol) };
    return planSemanticReviews({ analysis: facts({ ...after, bodyFingerprint: "sha256:" + id }),
        memory: { schemaVersion: 1, decisions: [decision] }, verificationResults: [] }, root, file).jobs[0];
}
const link = (m, calls = []) => ({ symbol: m.symbol, ownerType: m.className, methodName: m.methodName, arity: 1, varargs: false, calls });
const index = new DependencyIndex(root, [{ filePath: file, methods: [after], methodLinks: [link(after)] },
    { filePath: root + "/RefundJob.java", methods: [reader], methodLinks: [link(reader)] }]);

// The user's own example: is a field written by one method used in a query filter elsewhere?
const FIELD_USE = `function analyze(data, params) {
    const wanted = new RegExp("^(find|count|exists)By.*" + params.field, "i");
    const findings = data.methods.flatMap(m => calls(m.tree).filter(c => wanted.test(c.name)).map(c => m.owner + "#" + m.name + ": " + c.name));
    return {answer: findings.length + " query filter(s) use " + params.field, findings};
}`;
const NEED = "whether a database field written by one method is used in a query filter";
const codeQuestion = (code = FIELD_USE, params = [{ name: "field", value: "Status" }]) => ({ question: "Is status still read by a query?",
    check: "code", call: "none", assume: [], name: "fieldUsedInFilter", params, code });

async function review(job, rounds, options = {}, { second = "potential-conflict", missing = NEED } = {}) {
    const prompts = []; let asked = 0, reviews = 0;
    const provider = { generate: async (prompt, schema) => {
        prompts.push(prompt);
        if (schema.properties.enough) {
            const questions = rounds[asked++];
            return questions ? { enough: false, missing, questions } : { enough: true, missing: "", questions: [] };
        }
        const facts = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts;
        const pick = letter => Object.keys(facts).find(id => id.replace(/^J1\./, "").startsWith(letter));
        const status = ++reviews === 1 ? "no-conflict-observed" : second;
        return { results: [{ reviewId: "J1", decisionId: job.decision.id, status, confidence: "high",
            evidenceIds: reviews === 1 ? [] : ["C", "R", "G"].map(pick).filter(Boolean),
            explanation: "The status is no longer written but the refund job still filters by it.", consequence: "Refunds are missed." }] };
    } };
    const [outcome] = await Array.fromAsync(new SemanticReviewService(provider, options).reviewWithRecovery([job]));
    return { ...outcome, prompts };
}
async function withToolbox(run) {
    const folder = await mkdtemp(path.join(tmpdir(), "devrecall-toolbox-"));
    try { await run(new AnalysisToolbox(folder)); } finally { await rm(folder, { recursive: true, force: true }); }
}
const data = { requirement, before: null, after: { symbol, name: "cancel", calls: [], facts: [], shape: null }, delta: [], truncated: false,
    methods: [{ file: "RefundJob.java", symbol: reader.symbol, owner: "demo.RefundJob", name: "pending", annotations: [], calls: reader.calls, returnType: "void", shape: reader.semanticShape }] };

// ---- Sandbox -------------------------------------------------------------------------------
test("generated code has no way out of the sandbox", async () => {
    const probe = `function analyze() {
        const seen = ["process","require","fetch","setTimeout","console","WebAssembly","Date","__input"].filter(n => typeof globalThis[n] !== "undefined");
        let host = "none";
        try { host = String(analyze.constructor("return typeof process + typeof require")()); } catch (e) { host = "blocked"; }
        return {answer: host, findings: ["globals:" + seen.join()]};
    }`;
    const { result } = await runAnalysis(probe, data, {});
    assert.deepEqual(result, { answer: "undefinedundefined", findings: ["globals:"] });
    assert.equal((await runAnalysis("async function analyze(){ return await import('node:fs'); }", data, {})).ok, false);
});

test("runaway code is stopped and later analyses still run", async () => {
    const started = Date.now();
    for (const body of ["while (true) {}", "const a = []; while (true) a.push(new Array(1e5).fill(1));", "return Array(4294967295).indexOf(1);", "return analyze();", "throw new Error('x');", "return {answer: 1};"]) {
        assert.equal((await runAnalysis(`function analyze() { ${body} }`, data, {})).ok, false, body);
    }
    assert.ok(Date.now() - started < 15000);
    assert.equal((await runAnalysis(FIELD_USE, data, { field: "Status" })).ok, true);
});

test("a hard-coded answer is not evidence, and finding nothing is not proof of absence", async () => {
    const invented = await runGrounded(`function analyze() { return {answer: "Safe", findings: ["RefundJob#pending: fine"]}; }`, data, {});
    assert.equal(invented.kind, "error");
    assert.match(invented.error, /do not come from data/);
    assert.equal((await runGrounded(FIELD_USE, data, { field: "Colour" })).kind, "nothing");
    assert.equal((await runGrounded(FIELD_USE, data, { field: "Status" })).kind, "found");
});

// ---- Review --------------------------------------------------------------------------------
test("a change with no boolean: the model writes the analysis it lacks and finds the conflict", async () => {
    const { result, prompts, job } = await review(makeJob(), [[codeQuestion()]], { index });
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    assert.ok(result.evidence.some(fact => fact.kind === "analysis"));
    assert.match(result.followUp[0].outcome, /demo\.RefundJob#pending: findByStatus/);
    assert.match(prompts.at(-1), /generated, unreviewed/);
    assert.ok(!job.evidence.some(fact => fact.kind === "analysis"));
});

test("a failed analysis is corrected in the second round", async () => {
    const { result, prompts } = await review(makeJob(), [[codeQuestion("function analyze(data) { return data.nope.x; }")], [codeQuestion()]], { index });
    assert.match(result.followUp[0].outcome, /Analysis failed: TypeError/);
    assert.match(prompts[2], /data\.nope\.x/);
    assert.equal(result.status, "POTENTIAL_CONFLICT");
});

test("no conflict is withheld when the information asked for was never found", async () => {
    const failing = codeQuestion("function analyze() { throw new Error('no'); }");
    const { result } = await review(makeJob(), [[failing], [failing]], { index }, { second: "no-conflict-observed" });
    assert.equal(result.status, "UNKNOWN");
    assert.match(result.explanation, /Missing information: whether a database field/);
});

test("generated evidence alone cannot support a conflict", async () => {
    const job = makeJob();
    const provider = { generate: async (prompt, schema) => {
        if (schema.properties.enough) return prompt.includes("last round") ? { enough: true, missing: "", questions: [] } : { enough: false, missing: NEED, questions: [codeQuestion()] };
        const facts = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts;
        const generated = Object.keys(facts).filter(id => id.startsWith("G")).slice(0, 1);
        return { results: [{ reviewId: "J1", decisionId: job.decision.id, status: generated.length ? "potential-conflict" : "no-conflict-observed",
            confidence: "high", evidenceIds: generated, explanation: "Conflict.", consequence: "Bad." }] };
    } };
    const [outcome] = await Array.fromAsync(new SemanticReviewService(provider, { index }).reviewWithRecovery([job]));
    assert.equal(outcome.result, undefined);
    assert.match(outcome.failure, /did not cite/);
});

test("files that changed on disk are left out of project-wide analyses", async () => {
    const { result } = await review(makeJob(), [[codeQuestion()]], { index, isCurrent: async f => f !== "RefundJob.java" }, { second: "no-conflict-observed" });
    assert.match(result.followUp[0].outcome, /found nothing/);
    assert.equal(result.status, "UNKNOWN");
});

// ---- Toolset -------------------------------------------------------------------------------
test("needed twice, tested, approved, then reused by name", () => withToolbox(async toolbox => {
    await review(makeJob("one"), [[codeQuestion()]], { index, toolbox });
    await review(makeJob("one"), [[codeQuestion()]], { index, toolbox });
    assert.equal((await toolbox.load()).needs[0].count, 1, "The same change is counted once");
    assert.equal((await toolbox.readyForReview()).length, 0);
    await review(makeJob("two"), [[codeQuestion()]], { index, toolbox }, { missing: "whether a field written by one method is used in a database query filter" });
    const [need] = await toolbox.readyForReview();
    assert.equal(need.count, 2);
    assert.equal(need.proposal.name, "field-used-in-filter");
    assert.equal((await toolbox.approved()).length, 0, "Nothing is reusable before approval");

    const tests = await toolbox.approve(need.id, codeHash(need.proposal));
    assert.ok(tests.length === 4 && tests.every(t => t.passed), JSON.stringify(tests));
    const reuse = { question: "Is status filtered on?", check: "tool", call: "none", assume: [], name: "field-used-in-filter",
        params: [{ name: "field", value: "Status" }], code: "" };
    const { result, prompts } = await review(makeJob("three"), [[reuse]], { index, toolbox });
    assert.match(prompts[1], /"approvedAnalyses":\[\{"name":"field-used-in-filter"/);
    assert.match(JSON.stringify(result.evidence), /\(approved\)/);
    assert.equal((await toolbox.load()).needs.length, 1);
}));

test("editing an approved analysis withdraws approval; stale and failing proposals cannot be approved", () => withToolbox(async toolbox => {
    const need = await toolbox.record({ need: NEED, question: "q", decisionId: "D", snapshotKey: "s", outcome: "ok", working: {
        draft: { name: "field-use", description: NEED, params: { field: "Status" }, code: FIELD_USE }, data,
        result: (await runAnalysis(FIELD_USE, data, { field: "Status" })).result } });
    await assert.rejects(toolbox.approve(need.id, "sha256:other"), /changed since/);
    await toolbox.approve(need.id, codeHash(need.proposal));
    assert.equal((await toolbox.approved()).length, 1);
    const stored = JSON.parse(await readFile(toolbox.filePath, "utf-8"));
    stored.needs[0].proposal.code = FIELD_USE.replace("params.field", '"Status"');
    await writeFile(toolbox.filePath, JSON.stringify(stored));
    assert.equal((await toolbox.approved()).length, 0);
    const tests = await toolbox.approve(need.id, codeHash(stored.needs[0].proposal));
    assert.deepEqual(tests.filter(t => !t.passed).map(t => t.name), ["Uses its parameters instead of fixed names"]);
    assert.equal((await toolbox.approved()).length, 0);
    await toolbox.reject(need.id);
    assert.equal((await toolbox.readyForReview(1)).length, 0);
}));

test("needs without a working analysis are recorded, and a damaged file is never overwritten", () => withToolbox(async toolbox => {
    await review(makeJob(), [[]], { index, toolbox });
    const [need] = (await toolbox.load()).needs;
    assert.equal(need.need, NEED);
    assert.equal(need.proposal, undefined);
    await writeFile(path.join(path.dirname(toolbox.filePath), TOOLBOX_FILE), "{\"schemaVersion\":1,\"needs\":[{}]}");
    const { result } = await review(makeJob(), [[codeQuestion()]], { index, toolbox });
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    assert.equal(await readFile(toolbox.filePath, "utf-8"), "{\"schemaVersion\":1,\"needs\":[{}]}");
}));

test("names given by the model become safe tool names", () => {
    assert.equal(analysisName("Field Used/In Filter!"), "field-used-in-filter");
    assert.equal(analysisName("../../x"), "analysis");
    assert.equal(analysisName(""), "analysis");
});

test("test mode investigates after a first-pass conflict and never hides it", async () => {
    const job = makeJob();
    const run = async (requireAnalysis, code = FIELD_USE) => {
        const schemas = [], log = [];
        const provider = { generate: async (prompt, schema) => {
            schemas.push(schema);
            if (schema.properties.enough) return schemas.filter(s => s.properties.enough).length === 1
                ? { enough: false, missing: NEED, questions: [codeQuestion(code)] } : { enough: true, missing: "", questions: [] };
            const facts = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts;
            const cite = letter => Object.keys(facts).find(id => id.replace(/^J1\./, "").startsWith(letter));
            return { results: [{ reviewId: "J1", decisionId: job.decision.id, status: "potential-conflict", confidence: "high",
                evidenceIds: ["C", "R"].map(cite), explanation: "The status is no longer written.", consequence: "Refunds are missed." }] };
        } };
        const [outcome] = await Array.fromAsync(new SemanticReviewService(provider,
            { index, requireAnalysis, onStep: step => log.push(step.outcome) }).reviewWithRecovery([job]));
        assert.equal(outcome.result.status, "POTENTIAL_CONFLICT");
        return { ...outcome, schemas, log };
    };
    const normal = await run(false);
    assert.equal(normal.schemas.length, 1);
    assert.match(normal.log[0], /no follow-up is needed/);

    const forced = await run(true);
    const first = forced.schemas[1].properties;
    assert.deepEqual(first.enough, { enum: [false] });
    assert.deepEqual(first.questions.items.properties.check.enum, ["code"]);
    assert.equal(first.questions.items.properties.code.maxLength, undefined);
    assert.equal(typeof forced.schemas[2].properties.enough.type, "string", "Later rounds are not forced");
    assert.ok(forced.result.followUp.some(step => step.check?.kind === "code" && /findByStatus/.test(step.outcome)));

    const failed = await run(true, "function analyze() { throw new Error('no'); }");
    assert.match(failed.result.followUp[0].outcome, /Analysis failed/);
});

// ---- Replayed from the first run with qwen2.5-coder:14b on examples/business-intent-demo --------
const access = (op, body) => ({ ...method("demo.ReportAccess#canDownload(Membership, boolean)", ["member.isActive"],
    ["BlockStmt", "  ReturnStmt", "    BinaryExpr: " + op, "      NameExpr", "        SimpleName: organizationMember", "      MethodCallExpr",
        "        NameExpr", "          SimpleName: member", "        SimpleName: isActive"], body), statementKinds: ["ReturnStmt"] });
function accessJob(intent) {
    const path = root + "/ReportAccess.java", was = access("&&", "v1");
    const facts = m => ({ detections: [], deploymentContext: null, sourceFacts: { filePath: path, methods: [m] } });
    const decision = { id: "DEC-access", category: "authorization", title: "t", reason: intent, requirement: intent, condition: null, consequence: "c",
        source: { file: "ReportAccess.java", symbol: was.symbol, fingerprint: methodFingerprint(was), patternId: "AI_DISCOVERED_CONCERN" },
        status: "accepted", semanticBaseline: captureSemanticBaseline(facts(was), path, was.symbol) };
    return planSemanticReviews({ analysis: facts(access("||", "v2")), memory: { schemaVersion: 1, decisions: [decision] }, verificationResults: [] }, root, path).jobs[0];
}
const LOCKING = "How should the method handle concurrent modifications to the 'active' status of the member? — Use optimistic locking";
const STRICT = "Should the method `canDownload` return false if `member.isActive` returns false, or should it consider other factors? — Strict dependency on `active` status";
const REAL_CODE = "function analyze(data, params) { \n  const methods = data.methods.filter(method => method.name.includes(params.method-name));\n  if (methods.length > 0) {\n    return {answer: \"New method found that might handle the 'active' status check.\", findings: methods.map(method => `${method.file} · ${method.symbol}#${method.name}`)};\n  }\n  return {answer: \"No new method found that might handle the 'active' status check.\", findings: []};\n}";

test("real run: params.method-name works once a value is given, and a missing value is explained", async () => {
    const { normalizeCode } = await import("../dist/semantic/AnalysisSandbox.js");
    const code = normalizeCode(REAL_CODE);
    assert.match(code, /params\.methodName\)/);
    assert.equal((await runGrounded(code, data, { methodName: "pending" })).kind, "found");
    assert.match((await runGrounded(code, data, {})).error, /params\.methodName but params gave no value/);
    assert.equal(normalizeCode(FIELD_USE), FIELD_USE);
});

test("real run: the second round is told what failed, and an unchanged function is not run again", async () => {
    const wrong = codeQuestion(REAL_CODE, []);
    const { result, prompts } = await review(makeJob(), [[wrong], [wrong, codeQuestion(REAL_CODE, [{ name: "method-name", value: "pending" }])]], { index });
    assert.match(prompts[2], /These functions FAILED[\s\S]*params\.methodName but params gave no value/);
    assert.match(result.followUp[1].outcome, /already failed/);
    assert.match(result.followUp[2].outcome, /RefundJob\.java/);
});

test("the example in the prompt is itself a working analysis", async () => {
    const { ANALYSIS_GUIDE } = await import("../dist/semantic/AnalysisSandbox.js");
    const example = JSON.parse(ANALYSIS_GUIDE.split("Complete example of one question:\n")[1]);
    const run = await runGrounded(example.code, { ...data, methods: [{ ...data.methods[0], reads: ["demo.Order#status"],
        shape: ["BlockStmt", "  ReturnStmt", "    NameExpr", "      SimpleName: status"] }] }, { property: example.params[0].value });
    assert.deepEqual(run.result.findings, ["demo.RefundJob#pending: status"]);
});

test("real run: an access change is not reported against the locking requirement", async () => {
    const { result, prompts } = await review(accessJob(LOCKING), [[codeQuestion()]], { index });
    assert.equal(result.status, "NO_CONFLICT_OBSERVED");
    assert.equal(prompts.length, 1);
    const forced = await review(accessJob(LOCKING), [[codeQuestion()]], { index, requireAnalysis: true });
    assert.equal(forced.result.status, "NO_CONFLICT_OBSERVED", "Test mode shows the code but keeps the verdict");
    assert.ok(forced.result.followUp.length);
});

test("real run: the same change against the strict active requirement shows the broken case and cannot pass", async () => {
    const { result } = await review(accessJob(STRICT), [], { index }, { second: "no-conflict-observed" });
    assert.equal(result.needsReview, true);
    assert.ok(result.followUp.some(step => step.outcome ===
        "Case organizationMember = true, member.isActive() = false: returned value was false in the recorded version, true in the current version (behavior changed)"),
        JSON.stringify(result.followUp));
});

test("locking code that did change, and a second review that sees no connection", async () => {
    const { outsideLockingConcern } = await import("../dist/semantic/FollowUpInvestigation.js");
    const job = accessJob(LOCKING);
    assert.equal(outsideLockingConcern(job), true);
    assert.equal(outsideLockingConcern({ ...job, evidence: [...job.evidence, { id: "R9", kind: "removed", text: "Business: Invocation: member.getVersion()" }] }), false);
    assert.equal(outsideLockingConcern(accessJob(STRICT)), false);
    assert.equal(outsideLockingConcern(accessJob("Downloads must be locked unless the member is active.")), false);

    const other = makeJob();
    const provider = { generate: async (prompt, schema) => {
        if (schema.properties.enough) return prompt.includes("last round") ? { enough: true, missing: "", questions: [] } : { enough: false, missing: NEED, questions: [codeQuestion()] };
        const second = "changeAffectsTopic" in schema.properties.results.items.properties;
        const ids = Object.keys(JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts);
        return { results: [{ reviewId: "J1", decisionId: other.decision.id, ...(second ? { requirementTopic: "status", changeAffectsTopic: "no" } : {}),
            status: second ? "potential-conflict" : "no-conflict-observed", confidence: "high",
            evidenceIds: second ? ["C", "R"].map(k => ids.find(id => id.startsWith(k))) : [], explanation: "x", consequence: "y" }] };
    } };
    const [outcome] = await Array.fromAsync(new SemanticReviewService(provider, { index }).reviewWithRecovery([other]));
    assert.equal(outcome.result.status, "UNKNOWN");
});
