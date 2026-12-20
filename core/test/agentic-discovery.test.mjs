import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { AgentWorkspace } from "../dist/discovery/agent/AgentWorkspace.js";
import { AgenticDiscoveryService } from "../dist/discovery/agent/AgenticDiscoveryService.js";
import { ReviewService } from "../dist/discovery/ReviewService.js";

const root = "/project";
const wf = "RefundWorkflow.java", pr = "RefundProcessor.java";
const wfSym = "demo.RefundWorkflow#requestRefund(String)", prSym = "demo.RefundProcessor#processRefund(String,boolean)";
const method = (symbol, calls, shape = []) => ({symbol, className: symbol.split("#")[0], methodName: symbol.split("#")[1].split("(")[0],
    lineNumber: 5, annotations: [], unresolvedAnnotations: [], calls, hasBody: true, statementKinds: ["ExpressionStmt"],
    modifiers: ["public"], returnType: "void", bodyFingerprint: symbol + calls.join(), semanticShape: shape, semanticShapeComplete: true});
const link = (m, calls, arity) => ({symbol: m.symbol, ownerType: m.className, methodName: m.methodName, arity, varargs: false, calls});
const request = method(wfSym, ["processor.processRefund","approvals.isApproved"]);
const process = method(prSym, ["events.publishRefunded","payments.refund"]);
const wfSrc = {filePath: root + "/" + wf, methods: [request], contentFingerprint: "x",
    methodLinks: [link(request, [{targetType: "demo.RefundProcessor", methodName: "processRefund", arity: 2}], 1)]};
const prSrc = {filePath: root + "/" + pr, methods: [process], contentFingerprint: "x", methodLinks: [link(process, [], 2)]};
const makeIndex = () => new DependencyIndex(root, [wfSrc, prSrc]);
const remembered = {id: "DEC-1", category: "reliability", considerationId: "discovery:refund-once", title: "Refund once?",
    reason: "Refund must run at most once", requirement: "payments.refund must be invoked at most once per request",
    source: {file: pr, symbol: prSym, fingerprint: "f", patternId: "AI_DISCOVERED_CONCERN"}, condition: null,
    consequence: "dup", status: "accepted"};
const output = (decisions = []) => ({analysis: {detections: [], deploymentContext: null, sourceFacts: wfSrc},
    memory: {schemaVersion: 1, decisions}, verificationResults: []});

test("index exposes conservative direct callees and callers", () => {
    const i = makeIndex();
    assert.deepEqual(i.callees(wf, wfSym).map(e => e.method.symbol), [prSym]);
    assert.deepEqual(i.callers(pr, prSym).map(e => e.method.symbol), [wfSym]);
    assert.deepEqual(i.callers(wf, wfSym), []);
});

const ws = (decisions = []) => new AgentWorkspace(makeIndex(), decisions, [{id: "M1", file: wf, symbol: wfSym}]);

test("lookups stay inside the anchor neighbourhood and cannot repeat", async () => {
    const w = ws([remembered]);
    assert.ok(w.hasNeighbors());
    assert.deepEqual(w.allowedSymbols("M1"), [wfSym, prSym]);
    assert.equal((await w.run({tool: "callees", anchor: "M1", symbol: "demo.Secret#leak()"})).ok, false);
    assert.equal((await w.run({tool: "callees", anchor: "M9", symbol: wfSym})).ok, false);
    assert.equal((await w.run({tool: "callees", anchor: "M1", symbol: wfSym})).ok, true);
    assert.equal((await w.run({tool: "callees", anchor: "M1", symbol: wfSym})).note, "Lookup already performed.");
    const facts = w.extraFacts().M1;
    assert.ok(facts.every(f => f.startsWith("Related callee RefundProcessor#processRefund/2: ")));
    assert.ok(facts.some(f => f.includes("events.publishRefunded")));
});

test("remembered decisions of neighbours are retrievable and labelled as intent", async () => {
    const w = ws([remembered, {...remembered, id: "DEC-2", status: "dismissed", reason: "x", requirement: null}]);
    assert.equal((await w.run({tool: "decisions_for", anchor: "M1", symbol: prSym})).added, 2);
    assert.ok(w.extraFacts().M1.every(f => f.startsWith("Remembered requirement for processRefund(String,boolean) [")));
    assert.equal((await ws().run({tool: "method_facts", anchor: "M1", symbol: wfSym})).ok, false);
});

test("an isolated method gets no investigation", () => {
    const alone = new AgentWorkspace(new DependencyIndex(root, [wfSrc]), [], [{id: "M1", file: wf, symbol: wfSym}]);
    assert.equal(alone.hasNeighbors(), false);
});

const answer = {label: "Refund must be approved", reason: "r", consequence: "c", currentCodeImpact: "unclear", proposedCondition: null};
const question = evidenceIds => ({anchor: "M1", evidenceIds, category: "authorization", concernKey: "refund-approval",
    impact: "high", confidence: "high", question: "Must a refund require approval before it is processed?",
    explanation: "The workflow passes an approval flag to a processor whose own context shows refunds unconditional.",
    options: [answer, {...answer, label: "Approval is optional"}]});
const checks = [];

function scripted(steps, final) {
    const prompts = []; let n = 0;
    return {prompts, provider: {generate: async (prompt, schema) => {
        prompts.push({prompt, schema});
        // Route by phase: leftover investigation steps must never answer the final discovery call.
        const investigating = prompt.includes("read-only investigator");
        const next = investigating ? (n < steps.length ? steps[n++] : finish) : final;
        if (next instanceof Error) throw next;
        return typeof next === "function" ? next(prompt) : next;
    }}};
}
const lookup = (tool, symbol) => ({action: "lookup", tool, anchor: "M1", symbol});
const finish = {action: "finish", tool: "none", anchor: "none", symbol: "none"};

test("investigates, then discovery cites tool-gathered evidence", async () => {
    const trace = [];
    const {provider, prompts} = scripted([lookup("callees", wfSym), lookup("decisions_for", prSym), finish],
        {questions: [question(["M1.1", "M1.T1"])]});
    const service = new AgenticDiscoveryService(provider, {index: makeIndex(), onStep: s => trace.push(s)});
    const [q] = await service.generate(output([remembered]), root, checks, [], 2);
    assert.equal(prompts.length, 4); // 2 lookups + finish + final discovery call
    assert.equal(trace.length, 3);
    assert.ok(q.detection.evidence.citations.some(c => c.startsWith("Related callee RefundProcessor#processRefund/2")));
    const final = prompts[3].prompt;
    assert.match(final, /"M1\.T1"/);
    assert.match(final, /relatedFactsNote/);
    assert.match(final, /Remembered requirement for processRefund/);
    // step schema constrains symbols to the neighbourhood
    assert.deepEqual(prompts[0].schema.properties.symbol.enum, [wfSym, prSym, "none"]);
});

test("citing a tool fact that was never retrieved is rejected", async () => {
    const {provider} = scripted([lookup("callees", wfSym), finish], {questions: [question(["M1.1", "M1.T9"])]});
    assert.deepEqual(await new AgenticDiscoveryService(provider, {index: makeIndex()}).generate(output(), root, checks, [], 2), []);
});

test("remembered intent alone is not behavioral evidence", async () => {
    const {provider} = scripted([lookup("decisions_for", prSym), finish], {questions: [question(["M1.T1"])]});
    assert.deepEqual(await new AgenticDiscoveryService(provider, {index: makeIndex()}).generate(output([remembered]), root, checks, [], 2), []);
});

test("out-of-reach lookups and repeats end the loop without leaking facts", async () => {
    const trace = [];
    const {provider, prompts} = scripted([lookup("callees", "demo.Secret#leak()"), lookup("callees", "demo.Secret#leak()"), lookup("callees", wfSym)],
        {questions: []});
    await new AgenticDiscoveryService(provider, {index: makeIndex(), onStep: s => trace.push(s)}).generate(output(), root, checks, [], 2);
    assert.equal(trace.length, 2); // second useless step stops the loop
    assert.equal(prompts.length, 3); // two investigation calls + final
    assert.ok(!prompts[2].prompt.includes("relatedFactsNote"));
});

test("maxSteps is a hard cap", async () => {
    const {provider, prompts} = scripted([lookup("callees", wfSym), lookup("callers", wfSym), lookup("method_facts", prSym)], {questions: []});
    await new AgenticDiscoveryService(provider, {index: makeIndex(), maxSteps: 2}).generate(output(), root, checks, [], 2);
    assert.equal(prompts.length, 3);
});

test("a failing investigation still yields ordinary discovery", async () => {
    const {provider, prompts} = scripted([new Error("ollama down")], {questions: [question(["M1.1", "M1.2"])]});
    const result = await new AgenticDiscoveryService(provider, {index: makeIndex()}).generate(output(), root, checks, [], 2);
    assert.equal(result.length, 1);
    assert.equal(prompts.length, 2);
});

test("no neighbours means exactly one model call, same as today", async () => {
    const {provider, prompts} = scripted([], {questions: []});
    await new AgenticDiscoveryService(provider, {index: new DependencyIndex(root, [wfSrc])}).generate(output(), root, checks, [], 2);
    assert.equal(prompts.length, 1);
});

test("invalid model steps are tolerated and bounded", async () => {
    const {provider, prompts} = scripted([{nonsense: true}, "x", lookup("callees", wfSym)], {questions: []});
    await new AgenticDiscoveryService(provider, {index: makeIndex()}).generate(output(), root, checks, [], 2);
    assert.equal(prompts.length, 3);
});

test("ReviewService uses the agent only when configured", async () => {
    const knowledge = {getSupportedChecks: async () => [], load: async () => []};
    const calls = [];
    const local = {generate: async prompt => { calls.push(prompt.includes("read-only investigator") ? "step" : "discover");
        return calls.at(-1) === "step" ? finish : {questions: []}; }};
    const catalogProvider = {generate: async () => ({questions: []})};
    const plain = new ReviewService(catalogProvider, knowledge, local);
    const agentic = new ReviewService(catalogProvider, knowledge, local, {index: makeIndex()});
    await plain.generate(output(), root).catch(() => {});
    const plainCalls = [...calls]; calls.length = 0;
    await agentic.generate(output(), root).catch(() => {});
    assert.ok(!plainCalls.includes("step"));
    assert.ok(calls.includes("step"));
});
