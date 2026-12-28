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

const modelSteps = result => result.followUp.filter(step => step.origin === "model");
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
    assert.match(modelSteps(result)[0].outcome, /demo\.RefundJob#pending: findByStatus/);
    assert.match(prompts.at(-1), /generated, unreviewed/);
    assert.ok(!job.evidence.some(fact => fact.kind === "analysis"));
});

test("a failed analysis is corrected in the second round", async () => {
    const { result, prompts } = await review(makeJob(), [[codeQuestion("function analyze(data) { return data.nope.x; }")], [codeQuestion()]], { index });
    assert.match(modelSteps(result)[0].outcome, /data\.nope does not exist\. data has before and after/);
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
    assert.match(modelSteps(result)[0].outcome, /found nothing/);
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
            { ...(requireAnalysis ? { index } : {}), requireAnalysis, onStep: step => log.push(step.outcome) }).reviewWithRecovery([job]));
        assert.ok(outcome.result.status === "POTENTIAL_CONFLICT" || outcome.result.needsReview, "The finding stays visible");
        return { ...outcome, schemas, log };
    };
    const normal = await run(false);
    assert.ok(normal.schemas.length <= 3, "Only the test of the conflict, no second review");
    assert.equal(normal.result.status, "POTENTIAL_CONFLICT");
    assert.match(normal.log[0], /The facts already show it/);

    const forced = await run(true);
    const first = forced.schemas[1].properties;
    assert.deepEqual(first.enough, { enum: [false] });
    assert.deepEqual(first.questions.items.properties.check.enum, ["rule", "code"]);
    assert.equal(first.questions.items.properties.code.maxLength, undefined);
    assert.ok(forced.result.followUp.some(step => step.check?.kind === "code" && /findByStatus/.test(step.outcome)));

    const failed = await run(true, "function analyze() { throw new Error('no'); }");
    assert.match(modelSteps(failed.result)[0].outcome, /Analysis failed/);
    assert.equal(typeof failed.schemas[2].properties.enough.type, "string", "Later rounds are not forced");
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

test("real run: a refused rule still gets its correction when a function beside it found nothing", async () => {
    // Before this, the empty function counted as the answer and the investigation ended after one round.
    const { suspected, prompts } = await refusedRule();
    assert.equal(suspected.filter(step => step.check?.kind === "rule").length, 2);
    assert.match(prompts.at(-2), /- rule values\.price >= 0: Rule not usable/);
});

test("real run: the second round is told what failed, and an unchanged function is not run again", async () => {
    const wrong = codeQuestion(REAL_CODE, []);
    const { result, prompts } = await review(makeJob(), [[wrong], [wrong, codeQuestion(REAL_CODE, [{ name: "method-name", value: "pending" }])]], { index });
    assert.match(prompts[2], /These checks FAILED[\s\S]*params\.methodName but params gave no value/);
    assert.match(modelSteps(result)[1].outcome, /already gave no result/);
    assert.match(modelSteps(result)[2].outcome, /RefundJob\.java/);
});

test("the example in the prompt is itself a working analysis", async () => {
    const { ANALYSIS_GUIDE } = await import("../dist/semantic/AnalysisSandbox.js");
    const example = JSON.parse(ANALYSIS_GUIDE.split("Complete example of one question:\n")[1].split("\n")[0]);
    const run = await runGrounded(example.code, { ...data, methods: [{ ...data.methods[0], reads: ["demo.Order#status"],
        shape: ["BlockStmt", "  IfStmt", "    NameExpr", "      SimpleName: status", "    BlockStmt"] }] }, { property: example.params[0].value });
    assert.deepEqual(run.result.findings, ["demo.RefundJob#pending: if status"]);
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

// ---- Conflicts that rest on code the review has not seen --------------------------------------
async function firstConflict(job, { second = "potential-conflict", cite = ["C", "R", "Q"], needsOtherCode = "no", questions = [], options = { index } } = {}) {
    const prompts = []; let reviews = 0, asked = 0;
    const provider = { generate: async (prompt, schema) => {
        prompts.push(prompt);
        if (schema.properties.enough) return questions[asked] ? { enough: false, missing: NEED, questions: [questions[asked++]] } : { enough: true, missing: "", questions: [] };
        const facts = Object.keys(JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts);
        const pick = letters => letters.map(l => facts.find(id => id.replace(/^J1\./, "").startsWith(l))).filter(Boolean);
        return { results: [{ reviewId: "J1", decisionId: job.decision.id, confidence: "high",
            ...(++reviews === 1 ? { needsOtherCode, status: "potential-conflict", evidenceIds: pick(["C", "R", "D"]) }
                : { requirementTopic: "t", changeAffectsTopic: "yes", status: second, evidenceIds: pick(cite) }),
            explanation: "member.isActive or the status changed.", consequence: "Refunds are missed." }] };
    } };
    const [outcome] = await Array.fromAsync(new SemanticReviewService(provider, options).reviewWithRecovery([job]));
    return { result: outcome.result, prompts };
}

test("a guessed conflict about a named class is investigated, and one answer is enough", async () => {
    const { result, prompts } = await firstConflict(makeJob(), { questions: [codeQuestion(), codeQuestion()] });
    assert.equal(prompts.length, 3, "first review, one round of questions, second review");
    assert.match(prompts[1], /depends on demo\.RefundJob, which is not in the facts/);
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    assert.ok(result.followUp.some(step => step.check?.kind === "code"));
});

test("a guess that cannot be confirmed stays visible as unconfirmed", async () => {
    for (const second of ["insufficient-evidence", "no-conflict-observed"]) {
        // The model's own function is not enough to clear a suspicion.
        const { result } = await firstConflict(makeJob(), { second, cite: ["G"], questions: [codeQuestion()] });
        assert.equal(result.status, "UNKNOWN");
        assert.equal(result.needsReview, true);
        assert.match(result.explanation, /not confirmed because .*demo\.RefundJob/);
    }
});

test("the model can say itself that its conflict needs other code", async () => {
    const quiet = await firstConflict(makeJob(), { options: {} });
    assert.equal(quiet.prompts.filter(prompt => /This is a second look/.test(prompt)).length, 0);
    assert.equal(quiet.result.status, "POTENTIAL_CONFLICT");
    const flagged = await firstConflict(makeJob(), { options: {}, needsOtherCode: "yes" });
    assert.ok(flagged.prompts.length > 1);
    assert.equal(flagged.result.needsReview, true);
});

test("real run: the canDownload conflict is still reported after one model call", async () => {
    for (const needsOtherCode of ["no", "yes"]) {
        const { result, prompts } = await firstConflict(accessJob(STRICT), { needsOtherCode });
        assert.equal(result.status, "POTENTIAL_CONFLICT");
        assert.equal(prompts.length, 1);
    }
});

test("changed statements are paired with their direction, and never by guessing", async () => {
    const { deltaFacts } = await import("../dist/semantic/DeltaFacts.js");
    const facts = (...lines) => [...lines.map(l => "Business: " + l), "Business fact coverage: complete bounded lexical extraction"];
    assert.deepEqual(deltaFacts(facts("Invocation: order.setPhase(OrderPhase.CLOSED)"), facts("Invocation: order.setPhase(OrderPhase.SETTLED)"), ""),
        ["Statement changed: was order.setPhase(OrderPhase.CLOSED) in the recorded version, now order.setPhase(OrderPhase.SETTLED) in the current version"]);
    assert.deepEqual(deltaFacts(facts("Invocation: a.set(X)", "Invocation: a.set(Y)"), facts("Invocation: a.set(Z)"), ""), []);
    assert.deepEqual(deltaFacts(facts("Invocation: a.set(X)"), facts("Invocation: b.set(X)"), ""), []);
});

test("a newer analyzer does not make a recorded loop look changed", async () => {
    const { compareFacts } = await import("../dist/semantic/DeltaFacts.js");
    const done = "Business fact coverage: complete bounded lexical extraction", guard = "Business: Guard: order.getPhase() == OrderPhase.CLOSED [inside loop]";
    const access = "Data access: READ demo.Order#phase (scoped-accessor-candidate) · order.getPhase() == OrderPhase.CLOSED [inside loop]";
    assert.equal(compareFacts([guard, done], [access, guard, done], "").hasVisibleChange, false);
    assert.equal(compareFacts(["Business: Return: void", done], [access, guard, done], "").hasVisibleChange, true);
    const plain = { ...reader, dataAccesses: [] };
    assert.equal(methodFingerprint(plain), methodFingerprint({ ...plain, dataAccesses: [{ key: "demo.Order#phase", mode: "READ", kind: "scoped-accessor-candidate", context: "x" }] }));
});

test("a changed value is applied to the reader's condition, and nothing is guessed", async () => {
    const { readerEffects } = await import("../dist/semantic/ReaderCheck.js");
    const key = "demo.Order#phase", write = v => `Data access: WRITE ${key} (accessor-candidate) · order.setPhase(${v})`;
    const effect = (guard, before = "OrderPhase.CLOSED", after = "OrderPhase.SETTLED") => readerEffects(
        { evidence: [{ id: "A1", kind: "added", text: write(after) }, { id: "R1", kind: "removed", text: write(before) }] },
        [{ file: "J.java", method: { ...reader, dataAccesses: [{ key, mode: "READ", kind: "x", context: "x" }],
            behaviorFacts: [`Invocation: archive.add(order) [inside loop > ${guard}]`] } }])[0]?.effect;
    const expected = [
        ["if order.getPhase() == OrderPhase.CLOSED", "stops"], ["if order.getPhase() == OrderPhase.SETTLED", "starts"],
        ["if OrderPhase.CLOSED == order.getPhase()", "stops"], ["if order.getPhase() != OrderPhase.CLOSED", "starts"],
        ["else order.getPhase() == OrderPhase.CLOSED", "starts"], ["if order.getPhase().equals(OrderPhase.CLOSED)", "stops"],
        ["if ready && order.getPhase() == OrderPhase.CLOSED", "stops"], ["if order.getPhase() == OrderPhase.OPEN", "same"],
        // Not decidable from this condition alone.
        ["if ready || order.getPhase() == OrderPhase.CLOSED", undefined], ["if order.getPhase() == wanted", undefined],
        ["if order.getPhase() == Other.CLOSED", undefined], ["if other.getState() == OrderPhase.CLOSED", undefined],
        ["else ready && order.getPhase() == OrderPhase.CLOSED", undefined]
    ];
    for (const [guard, result] of expected) assert.equal(effect(guard), result, guard);
    assert.equal(effect("if order.getPhase() == OrderPhase.CLOSED", "OrderPhase.CLOSED", "next"), undefined);
    assert.equal(effect("if order.getPhase() == REDACTED_LITERAL", "REDACTED_LITERAL", "OrderPhase.SETTLED"), undefined);
    assert.equal(effect("if order.isPhase()", "true", "false"), "stops");
    assert.equal(effect("if !order.isPhase()", "true", "false"), "starts");
});

test("real run: a second review that forgets to cite the change is corrected once, and the slip is logged", async () => {
    const job = makeJob(), log = [], prompts = [];
    const provider = { generate: async (prompt, schema) => {
        if (schema.properties.enough) return prompts.length ? { enough: true, missing: "", questions: [] } : { enough: false, missing: NEED, questions: [codeQuestion()] };
        const facts = Object.keys(JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts);
        const pick = letter => facts.find(id => id.replace(/^J1\./, "").startsWith(letter));
        const second = "changeAffectsTopic" in schema.properties.results.items.properties;
        if (second) prompts.push(prompt);
        return { results: [{ reviewId: "J1", decisionId: job.decision.id, status: "potential-conflict", confidence: "high",
            evidenceIds: (!second ? ["C", "R"] : prompts.length === 1 ? ["G"] : ["G", "A", "R"]).map(pick), changeAffectsTopic: "yes", explanation: "x", consequence: "y" }] };
    } };
    const [{ result }] = await Array.fromAsync(new SemanticReviewService(provider, { index, onStep: step => log.push(step.outcome) }).reviewWithRecovery([job]));
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /PREVIOUS ANSWER WAS REJECTED: Conflict did not cite/);
    assert.ok(log.some(line => /Cited: G1\. Asking once more/.test(line)), log.join("\n"));
});

// ---- Running both versions on example inputs --------------------------------------------------
const bodyOf = (...statements) => ["BlockStmt", ...statements.flat().map(line => "  " + line)];
const nest = lines => lines.map(line => "  " + line);
const nameOf = n => ["NameExpr", "  SimpleName: " + n], op = (o, a, b) => ["BinaryExpr: " + o, ...nest(a), ...nest(b)];
const returns = e => ["ReturnStmt", ...nest(e)], when = (c, ...then) => ["IfStmt", ...nest(c), "  BlockStmt", ...then.flat().map(l => "    " + l)];
const callOn = (scope, n, ...args) => ["MethodCallExpr", ...nest(nameOf(scope)), "  SimpleName: " + n, ...args.flatMap(nest)];
const compareBodies = async (a, b, methods = []) => {
    const { compareVersions } = await import("../dist/semantic/AnalysisSandbox.js");
    const version = shape => ({ symbol: "demo.T#t()", name: "t", calls: [], facts: [], shape });
    return compareVersions({ ...data, before: version(a), after: version(b), methods });
};

test("both versions run on the same inputs: arithmetic, guards, helpers and call order", async () => {
    const amount = nameOf("amount"), fee = nameOf("fee");
    const sum = await compareBodies(bodyOf(returns(op("+", amount, fee))), bodyOf(returns(op("+", fee, amount))));
    assert.ok(sum.same === 150 && !sum.changed);
    const boundary = await compareBodies(bodyOf(returns(op(">=", amount, fee))), bodyOf(returns(op(">", amount, fee))));
    assert.ok(boundary.changed > 0 && boundary.example.resultChanged);
    const helper = await compareBodies(bodyOf(returns(op("*", amount, fee))), bodyOf(returns(["MethodCallExpr", "  SimpleName: times", ...nest(amount), ...nest(fee)])),
        [{ file: "T.java", symbol: "demo.T#times(int, int)", owner: "demo.T", name: "times", annotations: [], calls: [], returnType: "int", parameters: ["x", "y"], shape: bodyOf(returns(op("*", nameOf("x"), nameOf("y")))) }]);
    assert.equal(helper.same, 150);
    const reserve = ["ExpressionStmt", ...nest(callOn("stock", "reserve", nameOf("cart")))], charge = ["ExpressionStmt", ...nest(callOn("bank", "charge", nameOf("cart")))];
    const order = await compareBodies(bodyOf(reserve, charge), bodyOf(charge, reserve));
    assert.ok(order.changed === 150 && order.example.callsChanged);
    const guard = await compareBodies(bodyOf(when(callOn("order", "isPaid"), charge)), bodyOf(charge));
    assert.deepEqual(guard.inputs, { "order.isPaid()": "boolean" });
    assert.ok(guard.changed > 0);
});

test("what cannot be interpreted or seen is never called the same", async () => {
    const amount = nameOf("amount"), number = ["IntegerLiteralExpr"];
    const hidden = await compareBodies(bodyOf(returns(op(">", amount, number))), bodyOf(returns(op(">", amount, number))));
    assert.equal(hidden.hidden, true);
    assert.equal((await compareBodies(bodyOf(returns(op("/", amount, nameOf("n")))), bodyOf(returns(op("/", amount, nameOf("n")))))).imprecise, true);
    const locked = bodyOf(["SynchronizedStmt", "  ThisExpr", "  BlockStmt"]);
    assert.ok((await compareBodies(locked, locked)).undecided > 0);
    assert.equal(await compareBodies(null, bodyOf(returns(amount))), undefined);
});

test("generated code can test a rule with run(), and is told which values it left out", async () => {
    const fee = { ...data, before: { ...data.after, name: "fee", shape: bodyOf(returns(op("+", nameOf("amount"), nameOf("credit")))) },
        after: { ...data.after, name: "fee", shape: bodyOf(returns(op("-", nameOf("amount"), nameOf("credit")))) } };
    const { ANALYSIS_GUIDE } = await import("../dist/semantic/AnalysisSandbox.js");
    const example = ANALYSIS_GUIDE.split("on both versions:\n")[1];
    const outcome = await runGrounded(example, fee, {});
    assert.equal(outcome.kind, "found");
    assert.ok(outcome.result.findings.includes("fee: amount 0, credit 50 gave 50, now gives -50"), JSON.stringify(outcome));
    const missing = await runAnalysis("function analyze(data) { return {answer: 'x', findings: [String(run(data.after, {amount: 1}).undecided) + run(data.after, {amount: 1}).returned]}; }",
        { ...fee, after: { ...fee.after, shape: bodyOf(returns(op(">", nameOf("amount"), nameOf("credit")))) } }, {});
    assert.match(missing.result.findings[0], /needs a value for credit/);
});

// ---- Functions llama3.1:8b really wrote in the evaluation of 2026-12-22 -----------------------
const total = body => ({ symbol: "demo.PriceCalculator#total(double, double, double)", name: "total", calls: [], facts: [], shape: bodyOf(returns(body)) });
const [price, discount, tax] = ["price", "discount", "taxRate"].map(nameOf);
const discountFirst = total(op("*", ["EnclosedExpr", ...nest(op("-", price, discount))], tax)), taxFirst = total(op("-", op("*", price, tax), discount));
const LIMIT_TEST = `function analyze(data, params) {
  const limit = params.limit;
  const old = run(data.before, {price: limit, discount: 0, taxRate: 1});
  const now = run(data.after, {price: limit, discount: 0, taxRate: 1});
  if (now.undecided) return {answer: 'Not enough information', findings: []};
  if (now.returned < 0 && !(old.returned < 0)) return {answer: 'Broken', findings: [data.after.name]};
  return {answer: 'The new version obeys the rule on the limit itself', findings: []};
}`;

test("real run: a number that arrives as text is a number, and data.changedMethod is the changed method", async () => {
    const same = { ...data, before: discountFirst, after: discountFirst };
    const seen = await runAnalysis(`function analyze(data, params) {
        const r = run(data.after, {price: params.price, discount: "20", taxRate: 2});
        return {answer: data.changedMethod.name, findings: [String(r.returned), String(params.price + 1)]};
    }`, same, { price: "100" });
    assert.deepEqual([seen.result?.answer, seen.result?.findings], ["total", ["160", "101"]], JSON.stringify(seen));
    const wrong = await runAnalysis("function analyze(data) { return {answer: 'x', findings: [data.fields[0]]}; }", same, {});
    assert.match(wrong.error, /data\.fields does not exist\. data has before and after/);
    // A missing number used to give the text "(100 - discount)", which is never below zero: a rule that seems to hold.
    const partial = await runAnalysis("function analyze(data) { const r = run(data.after, {price: 100}); return {answer: 'x', findings: [String(r.returned), r.undecided]}; }", same, {});
    assert.deepEqual(partial.result.findings, ["undefined", "needs a value for discount, taxRate"]);
});

test("real run: 'the rule still holds' counts only if the test could have shown a difference", async () => {
    const tests = async (after, values) => (await runGrounded(LIMIT_TEST.replaceAll("discount: 0, taxRate: 1", values), { ...data, before: discountFirst, after }, { limit: "100" })).tests, count = async (...args) => { const { inputs, different } = await tests(...args); return { inputs, different }; };
    assert.deepEqual(await count(discountFirst, "discount: 0, taxRate: 1"), { inputs: 1, different: 0 });
    assert.deepEqual(await count(taxFirst, "discount: 0, taxRate: 1"), { inputs: 1, different: 0 });
    assert.deepEqual(await count(taxFirst, "discount: 20, taxRate: 2"), { inputs: 1, different: 1 });
    assert.deepEqual(await count(taxFirst, "discount: 20"), { inputs: 0, different: 0 }, "Undecided runs are no test");
    assert.deepEqual((await tests(taxFirst, "discount: 20, taxRate: 2")).examples, [{ inputs: [["discount", "20"], ["price", "100"], ["taxRate", "2"]],
        before: { returned: "160", threw: null, calls: [] }, after: { returned: "180", threw: null, calls: [] } }]);
});

const priceJob = after => ({ ...makeJob(), decision: { ...makeJob().decision, requirement: "The discount is subtracted before tax is applied.", dataKeys: [] }, logic: undefined,
    evidence: [{ id: "C1", kind: "current", text: "Business: Return: x" }, { id: "D1", kind: "delta", text: "Statement changed: was a in the recorded version, now b in the current version" }],
    versions: { before: { facts: [], shape: discountFirst.shape }, after: { facts: [], shape: after.shape } }, hasVisibleChange: true });
async function reviewPrice(after, code, limit = "100") {
    const prompts = [];
    let round = 0;
    const provider = { generate: async (prompt, schema) => {
        prompts.push(prompt);
        if (schema.properties.enough) return round++ ? { enough: true, missing: "", questions: [] } : { enough: false, missing: "whether the rule holds",
            questions: [{ question: "Does the rule hold?", check: "code", call: "none", assume: [], name: "limit-test", params: [{ name: "limit", value: limit }], code }] };
        const second = "changeAffectsTopic" in schema.properties.results.items.properties;
        return { results: [{ reviewId: "J1", decisionId: "DEC-1", confidence: "high", needsOtherCode: "no", requirementTopic: "t", changeAffectsTopic: "yes", explanation: "x", consequence: "y",
            status: second ? "potential-conflict" : "insufficient-evidence", evidenceIds: second ? ["C1", "D1"] : [] }] };
    } };
    const job = priceJob(after);
    job.decision = { ...job.decision, id: "DEC-1" };
    for await (const { result, failure } of new SemanticReviewService(provider, {}).reviewWithRecovery([job])) return { result, failure, prompts };
}

test("an empty test on inputs where nothing changed is sent back with inputs that differ; a real one becomes evidence", async () => {
    const weak = await reviewPrice(taxFirst, LIMIT_TEST);
    const [step] = modelSteps(weak.result);
    assert.match(step.outcome, /found nothing/);
    assert.match(step.hint, /same result on every input you tried.*They differ with price = \d+, discount = \d+, taxRate = \d+/);
    const real = await reviewPrice(taxFirst, LIMIT_TEST.replaceAll("discount: 0, taxRate: 1", "discount: 20, taxRate: 2"));
    assert.match(modelSteps(real.result)[0].outcome, /obeys the rule.* Tested: 1 example input on both versions, 1 with a different result; no input that breaks the rule was reported\./);
    assert.ok(real.prompts.at(-1).includes("generated, unreviewed"), "The second review sees the test");
});

test("a reported conflict carries the change as computed, whatever the model's wording", async () => {
    const { result } = await reviewPrice(taxFirst, LIMIT_TEST);
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    assert.match(result.change, /^Example with .*the recorded version returns .*the current version returns .*\(result changed\)$/);
});

test("real run: an explanation that calls an unchanged call missing gives way to the computed change", async () => {
    const guard = ["Call occurrences: appointment.isCancelled = 1", "Reach condition: appointment.isCancelled · true"], set = ["Call occurrences: appointment.setCancelled = 1", "Reach condition: appointment.setCancelled · true"];
    const explain = async (explanation, after = guard) => {
        const job = { ...makeJob(), logic: undefined, hasVisibleChange: true, versions: { before: { facts: [...guard, ...set], shape: null }, after: { facts: after, shape: null } }, evidence: [
            { id: "C1", kind: "current", text: "Call: appointment.isCancelled" }, { id: "D1", kind: "delta", text: "Boolean value no longer present: argument 1 of appointment.setCancelled: true" }, { id: "D2", kind: "delta", text: "Call count changed: appointment.setCancelled 1 → 0" }] };
        const provider = { generate: async (_, schema) => schema.properties.enough ? { enough: true, missing: "", questions: [] } : ({ results: [{ reviewId: "J1", decisionId: job.decision.id, confidence: "high", needsOtherCode: "no", explanation, consequence: "Refunded twice.", status: "potential-conflict", evidenceIds: ["C1", "D1"] }] }) };
        for await (const { result, failure } of new SemanticReviewService(provider, {}).reviewWithRecovery([job])) { assert.equal(failure, undefined); return result; }
    };
    const { log } = console; console.log = () => {};
    try {
        const wrong = await explain("The recorded version called `appointment.isCancelled()` before proceeding, while the current version does not. This change could lead to duplicate cancellations.");
        assert.equal(wrong.headline, "no longer calls appointment.setCancelled(true)");
        assert.equal(wrong.explanation, "The changed method no longer calls appointment.setCancelled(true). Refunded twice.");
        assert.equal(wrong.status, "POTENTIAL_CONFLICT");
        for (const right of ["A cancelled appointment is reminded, because appointment.isCancelled no longer returns true for it.", "appointment.setCancelled is no longer called, so appointment.isCancelled is missing its value."])
            assert.equal((await explain(right)).explanation, right);
        const gone = "The current version no longer calls appointment.isCancelled.";
        assert.equal((await explain(gone, [])).explanation, gone);
    } finally { console.log = log; }
});

test("real run: a parameter dropped from the correction keeps its earlier value, and Class#method is not a call", async () => {
    const code = "function analyze(data, params) { return {answer: 'x', findings: data.methods.filter(m => m.reads && m.reads.includes(params.property) && m.calls.includes(params.method)).map(m => m.name)}; }";
    const question = params => ({ ...codeQuestion(code, params) });
    const { result } = await review(makeJob(), [[question([{ name: "method", value: "demo.RefundJob#run" }, { name: "property", value: "demo.Order#status" }])],
        [question([{ name: "property", value: "demo.Order#total" }])]]);
    const steps = modelSteps(result);
    assert.match(steps[0].hint, /m\.calls never contains "demo\.RefundJob#run"/);
    assert.equal(steps[1].check.params.method, "demo.RefundJob#run");
    assert.doesNotMatch(steps[1].outcome, /gave no value/);
});

test("an input a generated test complains about becomes computed evidence that can support a conflict", async () => {
    const code = `function analyze(data, params) {
        const findings = [];
        for (const discount of [10, 50]) {
            const old = run(data.before, {price: 100, discount, taxRate: 2}), now = run(data.after, {price: 100, discount, taxRate: 2});
            if (discount === 50 && now.returned !== old.returned) findings.push("discount 50 gives " + now.returned + " instead of " + old.returned);
        }
        return {answer: "Discount after tax", findings};
    }`;
    const { prompts } = await reviewPrice(taxFirst, code);
    assert.ok(prompts.at(-1).includes("Generated test with discount = 50, price = 100, taxRate = 2: the recorded version returns 100, the current version returns 150 (result changed)"));
});

test("a changed value that other code uses is checked there before a conflict is reported", async () => {
    const write = value => ["Data access: WRITE demo.Order#status (accessor-candidate) · order.setStatus(" + value + ")"];
    const job = { ...makeJob(), logic: undefined, evidence: [{ id: "A1", kind: "added", text: write("Status.B")[0] }, { id: "R1", kind: "removed", text: write("Status.A")[0] }] };
    job.decision = { ...job.decision, requirement: "Somebody is told." };
    const { propertyUsers, unverifiedConflict } = await import("../dist/semantic/FollowUpInvestigation.js");
    const user = { ...reader, dataAccesses: [{ key: "demo.Order#status", mode: "READ", kind: "accessor-candidate", context: "order.getStatus()" }] };
    const withUser = new DependencyIndex(root, [{ filePath: root + "/RefundJob.java", methods: [user], methodLinks: [link(user)] }]);
    assert.deepEqual(propertyUsers(job, withUser).map(entry => entry.method.symbol), ["demo.RefundJob#pending()"]);
    assert.match(unverifiedConflict(job, withUser, false), /RefundJob#pending, which uses the changed value/);
    assert.equal(unverifiedConflict(job, index, false), undefined, "Nobody else uses it");
});

test("an explanation cut off by the length limit ends at a sentence", async () => {
    const { finishSentence } = await import("../dist/semantic/SemanticReviewService.js");
    const cut = "The recorded version subtracted the discount first. ".repeat(5) + "This violates the requirement that the discount应";
    assert.ok(finishSentence(cut).endsWith("first."));
    assert.equal(finishSentence("Short text without a stop"), "Short text without a stop");
});

test("real run: qwen2.5-coder compared a name with Class#method and looked for variables with calls()", async () => {
    const { result } = await reviewPrice(taxFirst, `function analyze(data, params) {
        const method = data.methods.find(m => m.name === params.limit);
        if (!method) return {answer: "Method not found", findings: []};
        return {answer: "x", findings: calls(method.tree, "discount").map(c => c.name)};
    }`, "demo.PriceCalculator#total");
    const { hint } = modelSteps(result)[0];
    assert.match(hint, /m\.name is only "total", never "demo\.PriceCalculator#total"/);
    assert.match(hint, /discount is a variable/);
});

test("real run: a conflict citing D1, R1 and A1 is accepted, and a rejected answer is told why", async () => {
    const job = { ...priceJob(taxFirst), evidence: [{ id: "C1", kind: "current", text: "Business: Return: b" }, { id: "A1", kind: "added", text: "Business: Return: b" },
        { id: "R1", kind: "removed", text: "Business: Return: a" }, { id: "D1", kind: "delta", text: "Statement changed: was a in the recorded version, now b in the current version" }] };
    const run = async cited => {
        const prompts = [];
        const provider = { generate: async prompt => {
            prompts.push(prompt);
            const ids = Object.keys(JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0].facts);
            return { results: [{ reviewId: "J1", decisionId: job.decision.id, status: "potential-conflict", confidence: "high", needsOtherCode: "no", explanation: "x", consequence: "y",
                evidenceIds: cited.map(id => ids.find(full => full.endsWith(id))) }] };
        } };
        const [outcome] = await Array.fromAsync(new SemanticReviewService(provider, {}).reviewWithRecovery([job]));
        return { ...outcome, prompts };
    };
    const accepted = await run(["D1", "R1", "A1"]);
    assert.equal(accepted.result?.status, "POTENTIAL_CONFLICT", accepted.failure);
    assert.equal(accepted.prompts.length, 2, "The review, and one unanswered question for a rule");
    for (const cited of [["A1"], ["R1"]]) {
        const rejected = await run(cited);
        assert.match(rejected.failure, /did not cite/);
        assert.match(rejected.prompts[1], /YOUR PREVIOUS ANSWER WAS REJECTED: Conflict did not cite .* Cited: [AR]1\./);
    }
});

async function refusedRule() {
    const prompts = []; let round = 0;
    const empty = "function analyze(data) { for (const price of [100, 200]) { const v = {price, discount: 10, taxRate: 2}; run(data.before, v); run(data.after, v); } return {answer: 'Same as expected', findings: []}; }";
    const question = (check, code) => ({ question: "Q " + check + round, check, call: "none", assume: [], name: "f", params: [], then: "none", code });
    const provider = { generate: async (prompt, schema) => {
        prompts.push(prompt);
        if (schema.properties.enough) return { enough: false, missing: "m", questions: round++ ? [question("rule", "result.returned === (values.price - values.discount) * values.taxRate")] : [question("rule", "values.price >= 0"), question("code", empty)] };
        const second = "changeAffectsTopic" in schema.properties.results.items.properties;
        return { results: [{ reviewId: "J1", decisionId: "DEC-status", confidence: "high", needsOtherCode: "yes", requirementTopic: "t", changeAffectsTopic: "yes", explanation: "x", consequence: "y",
            status: "potential-conflict", evidenceIds: second ? ["C1", "D1"] : ["J1.C1", "J1.D1"] }] };
    } };
    const [{ result }] = await Array.fromAsync(new SemanticReviewService(provider, {}).reviewWithRecovery([priceJob(taxFirst)]));
    return { suspected: result.followUp, prompts };
}

test("only an analysis that other changes can use is offered, with words that say what it is for", () => withToolbox(async toolbox => {
    const fixed = 'function analyze(data, params) { const job = data.methods.find(m => m.name === "pending"); return { answer: "The job", findings: job ? [job.owner + "#" + job.name] : [] }; }';
    const record = async (code, name, need, question, snapshotKey) => toolbox.record({ need, question, decisionId: "D", snapshotKey, outcome: "ok", working: {
        draft: { name, description: need, params: { field: "Status" }, code }, data, result: (await runAnalysis(code, data, { field: "Status" })).result } });
    // It has the name of one method of the project in its code.
    for (const change of ["one", "two"]) assert.equal((await record(fixed, "pending-check", "Whether the refund job is still right", "q", change)).proposal, undefined);
    assert.deepEqual([await toolbox.readyForReview(), await toolbox.reviewable()], [[], []]);
    // The model said "," where it should say what is missing.
    const question = "Which queries filter by the field this method writes?", need = await record(FIELD_USE, "field-use", ",", question, "one");
    assert.deepEqual([need.need, need.proposal.description], [question, question]);
    // The same function under another name and need is one entry.
    assert.equal((await record(FIELD_USE.replace(/\s+/g, "  "), "filter-check", "Is a stored value read somewhere else", "q", "two")).id, need.id);
    assert.deepEqual((await toolbox.readyForReview()).map(item => item.proposal.name), ["field-use"]);

    // What an earlier version saved is sorted out when it is shown.
    const stored = JSON.parse(await readFile(toolbox.filePath, "utf-8")), saved = stored.needs.find(item => item.id === need.id);
    saved.need = ",";
    stored.needs.push({ ...structuredClone(saved), id: "NEED-old", proposal: { ...saved.proposal, name: "old", code: fixed } });
    await writeFile(toolbox.filePath, JSON.stringify(stored));
    assert.deepEqual((await toolbox.reviewable()).map(item => [item.proposal.name, item.need]), [["field-use", question]]);
}));
