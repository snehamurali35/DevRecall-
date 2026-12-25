import test from "node:test";
import assert from "node:assert/strict";
import { methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { compareExpr, formatExpr, logicFacts, parseExpr, withLogicFacts } from "../dist/semantic/LogicModel.js";
import { captureSemanticBaseline, planSemanticReviews } from "../dist/semantic/SemanticEvidence.js";
import { SemanticReviewService } from "../dist/semantic/SemanticReviewService.js";

// ---- Shapes in the analyzer's format -------------------------------------------------------
const indent = lines => lines.map(line => "  " + line);
const node = (name, ...children) => [name, ...children.flatMap(indent)];
const name = value => node("NameExpr", ["SimpleName: " + value]);
const not = e => node("UnaryExpr: !", e);
const bin = (op, a, b) => node("BinaryExpr: " + op, a, b);
const bool = value => ["BooleanLiteralExpr: " + value];
const call = (scope, method, ...args) => node("MethodCallExpr", name(scope), ["SimpleName: " + method], ...args);
const run = e => node("ExpressionStmt", e);
const iff = (...parts) => node("IfStmt", ...parts);
const ret = (...value) => node("ReturnStmt", ...value);
const assign = (target, value) => node("AssignExpr: =", name(target), value);
const local = (id, value) => node("VariableDeclarationExpr", node("VariableDeclarator", ["PrimitiveType"], ["SimpleName: " + id], value));
const block = (...statements) => node("BlockStmt", ...statements);

const REFUND = run(call("payments", "refund", name("orderId")));
const LOG = run(call("audit", "record", name("orderId")));
const GUARDED = block(iff(name("approved"), block(REFUND)));
const FLIPPED = block(iff(not(name("approved")), block(REFUND)));
const EARLY_EXIT = block(iff(not(name("approved")), block(LOG, ret())), REFUND);

const reach = (shape, target = "payments.refund") =>
    logicFacts(shape, true).find(f => f.startsWith("Reach condition: " + target + " · "))?.split(" · ")[1];

// ---- Condition model -----------------------------------------------------------------------
test("reach conditions follow guards, exits with extra statements, and reassignment", () => {
    assert.equal(reach(GUARDED), "`approved`");
    assert.equal(reach(FLIPPED), "!`approved`");
    assert.equal(reach(EARLY_EXIT), "`approved`");
    assert.equal(reach(block(REFUND)), "true");
    // The boolean is overwritten before it is tested.
    assert.equal(reach(block(run(assign("approved", bool(true))), iff(name("approved"), block(REFUND)))), "true");
    assert.equal(reach(block(run(local("ok", bin("&&", name("approved"), name("owner")))), iff(name("ok"), block(REFUND)))),
        "`approved` && `owner`");
    assert.equal(reach(block(iff(bin("==", name("approved"), bool(false)), ret()), REFUND)), "`approved`");
});

test("what cannot be modelled is unknown, never a guess", () => {
    const conditional = block(iff(name("x"), block(run(assign("approved", bool(true))))), iff(name("approved"), block(REFUND)));
    assert.equal(reach(conditional), "unknown");
    assert.equal(reach(block(node("ForEachStmt", name("orders"), block(REFUND)))), "unknown");
    assert.equal(reach(block(node("TryStmt", block(LOG), node("CatchClause", ["Parameter"], block(REFUND))))), "unknown");
    assert.equal(reach(block(iff(node("InstanceOfExpr", name("a"), ["ClassOrInterfaceType"]), block(REFUND)))), "unknown");
    assert.deepEqual(logicFacts(GUARDED, false), ["Boolean logic coverage: incomplete"]);
});

test("expressions survive storage and equivalent rewrites compare as the same", () => {
    for (const text of ["`a` && !(`b` || `c`)", "!`order.isApproved()`", "(`a` || `b`) && unknown", "true"]) {
        assert.equal(formatExpr(parseExpr(text)), text);
    }
    assert.equal(formatExpr(parseExpr("`a` && (")), "unknown");
    assert.equal(compareExpr(parseExpr("!(`a` && `b`)"), parseExpr("!`b` || !`a`")).outcome, "same");
    const widened = compareExpr(parseExpr("`a` && `b`"), parseExpr("`a` || `b`"));
    assert.equal(widened.outcome, "changed");
    assert.equal(widened.after, true);
    assert.equal(compareExpr(parseExpr("unknown"), parseExpr("`a`")).outcome, "undetermined");
});

// ---- Review flow ---------------------------------------------------------------------------
const root = "/project", file = root + "/RefundProcessor.java", symbol = "demo.RefundProcessor#processRefund(String, boolean)";
const callsIn = shape => shape.flatMap((line, i) => line.trim() !== "MethodCallExpr" ? [] :
    [shape[i + 2].trim().slice(12) + "." + shape[i + 3].trim().slice(12)]);
const method = (shape, id) => ({ symbol, className: "demo.RefundProcessor", methodName: "processRefund", lineNumber: 5,
    annotations: [], unresolvedAnnotations: [], calls: callsIn(shape), hasBody: true, statementKinds: [], modifiers: ["public"],
    returnType: "void", bodyFingerprint: "sha256:" + id, semanticShape: shape, semanticShapeComplete: true });
const analysis = m => ({ detections: [], deploymentContext: null, sourceFacts: { filePath: file, methods: [m] } });
const APPROVAL = "payments.refund must only execute for approved orders.";
function jobFor(before, after, { requirement = APPROVAL, stripLogic = false } = {}) {
    const old = method(before, "before");
    const baseline = captureSemanticBaseline(analysis(old), file, symbol);
    if (stripLogic) baseline.facts = baseline.facts.filter(f => !/^(Reach condition|Boolean)/.test(f));
    const decision = { id: "DEC-approval", category: "business-invariant", title: "Refunds require approval", reason: requirement,
        requirement, source: { file: "RefundProcessor.java", symbol, fingerprint: methodFingerprint(old), patternId: "AI_DISCOVERED_CONCERN" },
        condition: null, consequence: "Unapproved refunds", status: "accepted", semanticBaseline: baseline };
    const [job] = planSemanticReviews({ analysis: analysis(method(after, "after")),
        memory: { schemaVersion: 1, decisions: [decision] }, verificationResults: [] }, root, file).jobs;
    return job;
}
/** Scripted model: first verdict, then questions, then the verdict given the answers. */
async function review(job, { first = "no-conflict-observed", questions = [], missing = "whether unapproved orders are blocked", second = "no-conflict-observed", cite = () => [], options, canReview } = {}) {
    const log = { prompts: [], reviews: 0, questionCalls: 0 };
    const provider = { generate: async (prompt, schema) => {
        log.prompts.push(prompt);
        if (schema.properties.questions) {
            log.questionCalls++;
            if (questions instanceof Error) throw questions;
            const rounds = questions.length && (questions[0] === undefined || Array.isArray(questions[0])) ? questions : [questions];
            const asked = rounds[log.questionCalls - 1];
            return asked ? { enough: false, missing, questions: asked } : { enough: true, missing: "", questions: [] };
        }
        log.reviews++;
        const input = JSON.parse(prompt.split("INPUT:\n")[1]).reviews[0];
        const status = log.reviews === 1 ? first : second;
        if (status instanceof Error) throw status;
        return { results: [{ reviewId: "J1", decisionId: job.decision.id, status, confidence: "high",
            evidenceIds: log.reviews === 1 ? [] : cite(input.facts),
            explanation: "payments.refund and approval were considered.", consequence: "Unapproved orders could be refunded." }] };
    } };
    const outcomes = [];
    for await (const o of new SemanticReviewService(provider, options).reviewWithRecovery([job], canReview)) outcomes.push(o);
    assert.equal(outcomes.length, 1);
    return { ...outcomes[0], log };
}
const probeIds = facts => Object.entries(facts).filter(([id]) => id.startsWith("P")).map(([id]) => id).slice(0, 1);

test("inverted guard: the model's two 'no conflict' verdicts cannot hide it", async () => {
    const { result, log } = await review(jobFor(GUARDED, FLIPPED), { cite: probeIds });
    assert.equal(log.questionCalls, 1);
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.needsReview, true);
    assert.match(result.explanation, /approved = /);
    assert.match(result.explanation, /behavior changed/);
});

test("a generated scenario runs on both versions and its answer can support a conflict", async () => {
    const { result, job, log } = await review(jobFor(GUARDED, block(REFUND)), {
        questions: [{ question: "Can an unapproved order now be refunded?", check: "scenario", call: "payments.refund",
            assume: [{ condition: "approved", value: false }] }],
        second: "potential-conflict", cite: probeIds });
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    const generated = result.followUp.find(step => step.origin === "model");
    assert.equal(generated.outcome, "Scenario approved = false: payments.refund was not reached in the recorded version, " +
        "reached in the current version (behavior changed)");
    assert.match(log.prompts.at(-1), /Can an unapproved order now be refunded\?/);
    assert.equal(job.evidence.some(fact => fact.kind === "probe"), false, "The caller's job is not modified");
});

test("condition widened from && to || is caught", async () => {
    const guard = op => block(iff(bin(op, name("approved"), name("owner")), block(REFUND)));
    const { result } = await review(jobFor(guard("&&"), guard("||")));
    assert.equal(result.needsReview, true);
});

test("boolean argument, return value and assignment changes are caught without a reachability change", async () => {
    const cases = [
        [block(run(call("payments", "refund", name("orderId"), name("approved")))), block(run(call("payments", "refund", name("orderId"), bool(true)))), APPROVAL],
        [block(ret(bool(false))), block(ret(bool(true))), "Orders are not approved by default: returned value false."],
        [block(run(assign("approved", bool(false))), LOG), block(run(assign("approved", bool(true))), LOG), "Orders start as not approved."]
    ];
    for (const [before, after, requirement] of cases.slice(0, 1).concat(cases.slice(2))) {
        const { result } = await review(jobFor(before, after, { requirement }));
        assert.equal(result.needsReview, true, requirement);
        assert.match(result.explanation, /Boolean value/);
    }
    const returned = jobFor(cases[1][0], cases[1][1], { requirement: cases[1][2] });
    assert.ok(returned.evidence.some(f => f.kind === "delta" && f.text === "Boolean value changed: returned value: false → true"));
});

test("equivalent rewrite keeps its 'no conflict' result", async () => {
    const { result } = await review(jobFor(GUARDED, EARLY_EXIT), { cite: probeIds });
    assert.equal(result.status, "NO_CONFLICT_OBSERVED");
    assert.ok(result.followUp.some(step => /same cases in both versions/.test(step.outcome)));
});

test("a changed condition on an unrelated call does not raise a review notice", async () => {
    const extra = condition => block(iff(name("approved"), block(REFUND)), iff(condition, block(LOG)));
    const job = jobFor(extra(name("verbose")), extra(not(name("verbose"))));
    const cited = await review(job, { cite: probeIds });
    assert.equal(cited.result.status, "NO_CONFLICT_OBSERVED");
    const ignored = await review(job);
    assert.equal(ignored.result.status, "UNKNOWN");
    assert.equal(ignored.result.needsReview, undefined);
});

test("other changes: one extra request when the model says the facts are enough", async () => {
    const { result, log } = await review(jobFor(GUARDED, block(iff(name("approved"), block(REFUND, LOG)))), { questions: [undefined] });
    assert.equal(result.status, "NO_CONFLICT_OBSERVED");
    assert.equal(log.prompts.length, 2);
});

test("a first-pass conflict is reported directly", async () => {
    const job = jobFor(GUARDED, FLIPPED);
    const provider = { generate: async () => ({ results: [{ reviewId: "J1", decisionId: job.decision.id, status: "potential-conflict",
        confidence: "high", evidenceIds: ["C", "D"].map(k => "J1." + job.evidence.find(f => f.id.startsWith(k) && f.text.includes("payments.refund")).id),
        explanation: "payments.refund now runs when not approved.", consequence: "Unapproved refunds." }] }) };
    for await (const { result } of new SemanticReviewService(provider).reviewWithRecovery([job])) {
        assert.equal(result.status, "POTENTIAL_CONFLICT");
        // No model call follows. The example of what differs is computed.
        assert.deepEqual(result.followUp.map(step => step.origin), ["built-in"]);
        assert.match(result.followUp[0].outcome, /the recorded version calls payments\.refund\(orderId\), the current version makes no calls/);
    }
});

test("provider failures and invented checks do not restore 'no conflict'", async () => {
    const down = await review(jobFor(GUARDED, FLIPPED), { questions: new Error("refused"), second: new Error("refused") });
    assert.equal(down.result.needsReview, true);
    const invented = await review(jobFor(GUARDED, FLIPPED), { questions: [
        { question: "Run a shell command?", check: "exec", call: "none", assume: [] },
        { question: "Is it reached?", check: "scenario", call: "payments.refund", assume: [{ condition: "madeUp", value: true }] }
    ] });
    assert.equal(invented.result.needsReview, true);
    assert.equal(invented.result.followUp.filter(s => /^Skipped/.test(s.outcome)).length, 2);
});

test("superseded source stops before follow-up questions", async () => {
    const { result, failure, log } = await review(jobFor(GUARDED, FLIPPED), { canReview: async () => false });
    assert.equal(result, undefined);
    assert.match(failure, /superseded/);
    assert.equal(log.prompts.length, 1);
});

test("baselines saved before this feature are compared too", async () => {
    const job = jobFor(GUARDED, FLIPPED, { stripLogic: true });
    assert.ok(job.logic);
    assert.equal((await review(job)).result.needsReview, true);
    // Truncated stored syntax must not be rebuilt into a wrong condition.
    const long = Array.from({ length: 42 }, (_, i) => "Syntax " + (i + 1) + ": BlockStmt");
    assert.equal(withLogicFacts(["Call context coverage: complete bounded lexical shape", ...long]).length, 43);
});

test("a caller lookup supplies upstream evidence, and stale files are excluded", async () => {
    const job = jobFor(GUARDED, block(REFUND));
    const callerSymbol = "demo.RefundWorkflow#request(String, boolean)";
    const callerShape = block(iff(name("approved"), block(run(call("processor", "processRefund")))));
    const index = new DependencyIndex(root, [
        { filePath: file, methods: [method(block(REFUND), "after")], methodLinks: [{ symbol, ownerType: "demo.RefundProcessor",
            methodName: "processRefund", arity: 2, varargs: false, calls: [] }] },
        { filePath: root + "/RefundWorkflow.java", methods: [{ ...method(callerShape, "caller"), symbol: callerSymbol }],
            methodLinks: [{ symbol: callerSymbol, ownerType: "demo.RefundWorkflow", methodName: "request", arity: 2, varargs: false,
                calls: [{ targetType: "demo.RefundProcessor", methodName: "processRefund", arity: 2 }] }] }]);
    const questions = [{ question: "Is approval now checked by the caller?", check: "callers", call: "none", assume: [] }];
    const seen = [];
    const fresh = await review(job, { questions, options: { index, isFresh: async () => true, onStep: s => seen.push(s) } });
    assert.match(fresh.result.followUp.at(-1).outcome, /if-then\(cond: approved\)/);
    assert.equal(seen.filter(step => step.question !== "(status)").length, fresh.result.followUp.length);
    // Upstream evidence informs the developer; it does not silently clear the change.
    assert.equal(fresh.result.needsReview, true);
    const stale = await review(job, { questions, options: { index, isFresh: async () => false } });
    assert.match(stale.result.followUp.at(-1).outcome, /could not be verified current/);
});

test("a guard is still compared in a method with many other calls", async () => {
    const many = Array.from({ length: 20 }, (_, i) => run(call("audit", "step" + i)));
    const { result, log } = await review(jobFor(block(...many, iff(name("approved"), block(REFUND))), block(...many, REFUND)));
    assert.equal(result.needsReview, true);
    assert.match(result.explanation, /payments\.refund/);
    assert.ok(!/audit\.step5 · true/.test(log.prompts[0]), "Unconditional calls are not sent to the model");
});
