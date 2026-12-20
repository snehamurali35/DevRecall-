import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { AgentWorkspace } from "../dist/discovery/agent/AgentWorkspace.js";
import { AgenticDiscoveryService } from "../dist/discovery/agent/AgenticDiscoveryService.js";
import { isQuestionCurrent, methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";
import { investigatedSources, dependenciesFromInvestigation, mergeDependencies } from "../dist/discovery/Provenance.js";

const root = "/project";
const wfFile = "RefundWorkflow.java", prFile = "RefundProcessor.java";
const wfSym = "demo.RefundWorkflow#requestRefund(String)", prSym = "demo.RefundProcessor#refund(String)";
const call = (scope, name, argName = "orderId") => [`MethodCallExpr`, `  NameExpr`, `    SimpleName: ${scope}`, `  SimpleName: ${name}`, `  NameExpr`, `    SimpleName: ${argName}`];
const indent = (lines, n) => lines.map(l => " ".repeat(n) + l);
const guarded = ["BlockStmt", "  IfStmt", ...indent(call("approval", "isApproved"), 4), "    BlockStmt", "      ExpressionStmt", ...indent(call("processor", "refund"), 8)];
const unguarded = ["BlockStmt", "  ExpressionStmt", ...indent(call("processor", "refund"), 4)];
const mk = (symbol, calls, body, shape = []) => ({symbol, className: symbol.split("#")[0], methodName: symbol.split("#")[1].split("(")[0],
    lineNumber: 5, annotations: [], unresolvedAnnotations: [], calls, hasBody: true, statementKinds: ["IfStmt"], modifiers: ["public"],
    returnType: "void", bodyFingerprint: body, semanticShape: shape, semanticShapeComplete: true});
const link = (m, calls, arity) => ({symbol: m.symbol, ownerType: m.className, methodName: m.methodName, arity, varargs: false, calls});
const processorCall = {targetType: "demo.RefundProcessor", methodName: "refund", arity: 1};
const workflow = (shape = guarded, calls = ["approval.isApproved", "processor.refund"], body = "wf-v1", links = [processorCall]) => {
    const m = mk(wfSym, calls, body, shape);
    return {filePath: `${root}/${wfFile}`, methods: [m], contentFingerprint: body, methodLinks: [link(m, links, 1)]};
};
const processorMethod = mk(prSym, ["payments.refund"], "pr-v1");
const processorSrc = {filePath: `${root}/${prFile}`, methods: [processorMethod], contentFingerprint: "pr", methodLinks: [link(processorMethod, [], 1)]};
const makeIndex = (wf = workflow()) => new DependencyIndex(root, [processorSrc, wf]);
const output = (sourceFacts, decisions = []) => ({analysis: {detections: [], deploymentContext: null, sourceFacts},
    memory: {schemaVersion: 1, decisions}, verificationResults: []});

const answer = {label: "Refunds always require approval", reason: "r", consequence: "c", currentCodeImpact: "approval is checked by the caller", proposedCondition: null};
const question = evidenceIds => ({anchor: "M1", evidenceIds, category: "authorization", concernKey: "refund-approval", impact: "high",
    confidence: "high", question: "Must refunds always require approval?", explanation: "The caller guards the refund with an approval check.",
    options: [answer, {...answer, label: "Approval is optional"}]});
const step = (tool, symbol) => ({action: "lookup", tool, anchor: "M1", symbol});
const finish = {action: "finish", tool: "none", anchor: "none", symbol: "none"};
const scripted = (steps, final) => { let n = 0; return {generate: async prompt =>
    prompt.includes("read-only investigator") ? (n < steps.length ? steps[n++] : finish) : final}; };

async function discover({steps, ids, index = makeIndex(), isFresh}) {
    const provider = scripted(steps, {questions: [question(ids)]});
    const [q] = await new AgenticDiscoveryService(provider, {index, isFresh}).generate(output(processorSrc), root, [], [], 2);
    return {q, index};
}
const decisionFrom = (q, extra = {}) => ({id: "DEC-approval", category: "authorization", title: q.question.question,
    reason: "Refunds always require approval", requirement: "Refunds must only run after approval", considerationId: "discovery:refund-approval",
    source: {file: prFile, symbol: prSym, fingerprint: q.detection.evidence.methodFingerprint, patternId: "AI_DISCOVERED_CONCERN"},
    condition: null, consequence: "unapproved refunds", status: "accepted", evidence: q.detection.evidence.citations,
    dependencies: mergeDependencies([], dependenciesFromInvestigation(q)), ...extra});

test("the agent's cited caller evidence is recorded as structured provenance", async () => {
    const {q} = await discover({steps: [step("callers", prSym)], ids: ["M1.1", "M1.T1"]});
    const [source] = investigatedSources(q);
    assert.equal(source.kind, "method");
    assert.equal(source.relationship, "caller");
    assert.equal(source.file, wfFile);
    assert.equal(source.symbol, wfSym);
    assert.equal(source.methodFingerprint, methodFingerprint(workflow().methods[0]));
    assert.ok(source.facts.some(f => /Call context: processor\.refund · if-then\(cond: approval\.isApproved/.test(f)));
    assert.equal(source.cited.length, 1);
});

test("only evidence the question cites becomes provenance", async () => {
    const uncited = await discover({steps: [step("callers", prSym)], ids: ["M1.1"]});
    assert.deepEqual(investigatedSources(uncited.q), []);
    assert.equal("investigated" in uncited.q.detection.evidence, false);
});

test("REGRESSION: changing the investigated caller now produces a historical review job", async () => {
    const {q, index} = await discover({steps: [step("callers", prSym)], ids: ["M1.1", "M1.T1"]});
    const decision = decisionFrom(q);
    // Before the fix a decision recorded only callee dependencies (here: none) and the caller file was unmapped.
    const legacy = {...decision, dependencies: []};
    const guardRemoved = workflow(unguarded, ["processor.refund"], "wf-v2");
    const plan = (d, idx) => { idx.update(guardRemoved); return planDependencyReviews(output(guardRemoved, [d]), idx, `${root}/${wfFile}`); };
    assert.equal(plan(legacy, makeIndex()).jobs.length, 0, "old behaviour: nothing reviewed");

    const idx = makeIndex();
    idx.rebuildDecisions([decision]);
    assert.deepEqual([...idx.affected(`${root}/${wfFile}`)], ["DEC-approval"]);
    const {jobs, unavailable} = plan(decision, idx);
    assert.equal(unavailable.length, 0);
    assert.equal(jobs.length, 1);
    const [job] = jobs;
    assert.equal(job.baselineKind, "recorded-method-facts");
    assert.equal(job.relatedContext.changedFile, wfFile);
    assert.equal(job.relatedContext.relationship, `${wfSym} -> ${prSym}`);
    assert.ok(job.evidence.some(f => f.kind === "delta" &&
        /Call context changed: processor\.refund: .*if-then\(cond: approval\.isApproved.* → no enclosing context observed/.test(f.text)), JSON.stringify(job.evidence.map(e => e.text)));
    assert.ok(job.evidence.some(f => f.kind === "context" && f.text.includes(prSym)));
    assert.deepEqual(job.contextFiles.sort(), [prFile, wfFile].sort());
});

test("an unchanged caller is not reviewed again", async () => {
    const {q} = await discover({steps: [step("callers", prSym)], ids: ["M1.1", "M1.T1"]});
    const idx = makeIndex(); const d = decisionFrom(q);
    idx.rebuildDecisions([d]);
    const plan = planDependencyReviews(output(workflow(), [d]), idx, `${root}/${wfFile}`);
    assert.equal(plan.jobs.length, 0);
    assert.equal(plan.unchanged.length, 1);
});

test("a caller that stops calling the anchor is still reviewed, not reported as unavailable", async () => {
    const {q} = await discover({steps: [step("callers", prSym)], ids: ["M1.1", "M1.T1"]});
    const d = decisionFrom(q);
    const moved = workflow(["BlockStmt"], ["helper.doRefund"], "wf-v3", []);
    const idx = makeIndex(); idx.rebuildDecisions([d]); idx.update(moved);
    const plan = planDependencyReviews(output(moved, [d]), idx, `${root}/${wfFile}`);
    assert.equal(plan.unavailable.length, 0);
    assert.equal(plan.jobs.length, 1);
    assert.match(plan.jobs[0].relatedContext.relationship, /no longer resolves to a direct call/);
});

test("a deleted investigated method is reported as unavailable", async () => {
    const {q} = await discover({steps: [step("callers", prSym)], ids: ["M1.1", "M1.T1"]});
    const d = decisionFrom(q);
    const gone = {filePath: `${root}/${wfFile}`, methods: [], methodLinks: [], contentFingerprint: "gone"};
    const idx = makeIndex(); idx.rebuildDecisions([d]); idx.update(gone);
    const plan = planDependencyReviews(output(gone, [d]), idx, `${root}/${wfFile}`);
    assert.equal(plan.jobs.length, 0);
    assert.equal(plan.unavailable.length, 1);
});

test("callee captures win on identity when merging dependencies", () => {
    const callee = {file: "A.java", symbol: "a#x()", relationship: "a#y() -> a#x()", methodFingerprint: "f", facts: []};
    assert.deepEqual(mergeDependencies([callee], [{...callee, relationship: "investigated:method"}]), [callee]);
});

const ctx = idx => ({method: (file, symbol) => idx.method(file, symbol)?.method});

test("question currency covers investigated methods", async () => {
    const {q} = await discover({steps: [step("callers", prSym)], ids: ["M1.1", "M1.T1"]});
    const out = output(processorSrc);
    assert.equal(isQuestionCurrent(q, out), true, "no context: anchor-only, as before");
    assert.equal(isQuestionCurrent(q, out, ctx(makeIndex())), true);
    const changed = makeIndex(workflow(unguarded, ["processor.refund"], "wf-v2"));
    assert.equal(isQuestionCurrent(q, out, ctx(changed)), false, "caller changed since generation");
    assert.equal(isQuestionCurrent(q, out, ctx(new DependencyIndex(root, [processorSrc]))), false, "investigated method missing");
});

test("question currency covers remembered decisions that supplied evidence", async () => {
    const remembered = {id: "DEC-other", category: "reliability", title: "t", reason: "Refund runs once", requirement: "refund at most once",
        source: {file: prFile, symbol: prSym, fingerprint: "x", patternId: "AI_DISCOVERED_CONCERN"}, condition: null, consequence: "c", status: "accepted"};
    // Remembered intent alone is not behavioural evidence: citing only it is rejected.
    const onlyIntent = scripted([step("decisions_for", prSym)], {questions: [question(["M1.T1"])]});
    assert.deepEqual(await new AgenticDiscoveryService(onlyIntent, {index: makeIndex()}).generate(output(processorSrc, [remembered]), root, [], [], 2), []);
    const provider2 = scripted([step("decisions_for", prSym), step("callers", prSym)], {questions: [question(["M1.1", "M1.T1", "M1.T2"])]});
    const [q2] = await new AgenticDiscoveryService(provider2, {index: makeIndex()}).generate(output(processorSrc, [remembered]), root, [], [], 2);
    assert.deepEqual(investigatedSources(q2).map(s => s.kind).sort(), ["decision", "method"]);
    const out = (d) => output(processorSrc, [d]);
    assert.equal(isQuestionCurrent(q2, out(remembered), ctx(makeIndex())), true);
    assert.equal(isQuestionCurrent(q2, out({...remembered, requirement: "refund exactly twice"}), ctx(makeIndex())), false);
    assert.equal(isQuestionCurrent(q2, out({...remembered, status: "dismissed"}), ctx(makeIndex())), false);
    assert.equal(isQuestionCurrent(q2, output(processorSrc, []), ctx(makeIndex())), false, "decision deleted");
});

test("stale linked files are never used as evidence; refreshed ones are", async () => {
    const stale = new AgentWorkspace(makeIndex(), [], [{id: "M1", file: prFile, symbol: prSym}], async () => false);
    const outcome = await stale.run({tool: "callers", anchor: "M1", symbol: prSym});
    assert.equal(outcome.ok, false);
    assert.match(outcome.note, /could not be verified current/);
    assert.deepEqual(stale.extraFacts(), {});

    const idx = makeIndex();
    let calls = 0;
    const refreshing = new AgentWorkspace(idx, [], [{id: "M1", file: prFile, symbol: prSym}], async file => {
        calls++; if (file === wfFile) idx.update(workflow(unguarded, ["processor.refund"], "wf-v2")); return true; });
    await refreshing.run({tool: "callers", anchor: "M1", symbol: prSym});
    await refreshing.run({tool: "method_facts", anchor: "M1", symbol: wfSym});
    assert.equal(calls, 1, "freshness is checked once per file");
    const [src] = refreshing.extraSources().M1;
    assert.equal(src.methodFingerprint, methodFingerprint(workflow(unguarded, ["processor.refund"], "wf-v2").methods[0]),
        "provenance reflects the refreshed method, not the stale scan");
});

// ---- multi-hop: anchor <- B <- C --------------------------------------------------------
const hopMethod = (sym, calls, body) => mk(sym, calls, body);
const hopSrc = (file, m, to) => ({filePath: `${root}/${file}`, methods: [m], contentFingerprint: m.bodyFingerprint,
    methodLinks: [link(m, to, 0)]});
const hA = hopMethod("d.A#leaf()", ["pay.refund"], "a1"), hB = hopMethod("d.B#mid()", ["a.leaf"], "b1"), hC = hopMethod("d.C#top()", ["b.mid"], "c1");
const toA = [{targetType: "d.A", methodName: "leaf", arity: 0}], toB = [{targetType: "d.B", methodName: "mid", arity: 0}];
const hopIndex = (b = hB, c = hC) => new DependencyIndex(root, [hopSrc("A.java", hA, []), hopSrc("B.java", b, toA), hopSrc("C.java", c, toB)]);
async function hopDiscover(ids) {
    const outA = output(hopSrc("A.java", hA, []));
    const provider = scripted([step("callers", hA.symbol), step("callers", hB.symbol)], {questions: [question(ids)]});
    const [q] = await new AgenticDiscoveryService(provider, {index: hopIndex()}).generate(outA, root, [], [], 2);
    return q;
}
const hopDecision = q => ({id: "DEC-hop", category: "c", title: "t", reason: "r", requirement: "r", condition: null, consequence: "c", status: "accepted",
    source: {file: "A.java", symbol: hA.symbol, fingerprint: q.detection.evidence.methodFingerprint, patternId: "AI_DISCOVERED_CONCERN"},
    dependencies: dependenciesFromInvestigation(q)});
const hopPlan = (d, b, c, file) => { const idx = hopIndex(b, c); idx.rebuildDecisions([d]);
    const facts = file === "C.java" ? hopSrc("C.java", c, toB) : hopSrc("B.java", b, toA);
    return {idx, plan: planDependencyReviews(output(facts, [d]), idx, `${root}/${file}`)}; };

test("a two-hop chain is described as a chain, not as a broken direct call", async () => {
    const q = await hopDiscover(["M1.1", "M1.T1", "M1.T2"]);
    const [b, c] = investigatedSources(q);
    assert.equal(b.via, undefined);
    assert.deepEqual(c.via, {file: "B.java", symbol: hB.symbol});
    const {plan} = hopPlan(hopDecision(q), hB, hopMethod("d.C#top()", ["b.mid", "x.y"], "c2"), "C.java");
    assert.equal(plan.jobs.length, 1);
    assert.equal(plan.jobs[0].relatedContext.relationship, "d.C#top() -> d.B#mid() -> d.A#leaf()");
    assert.deepEqual(plan.jobs[0].contextFiles.sort(), ["A.java", "B.java", "C.java"]);
});

test("citing only the far file still saves the intermediate file on the path", async () => {
    const q = await hopDiscover(["M1.1", "M1.T2"]);
    const sources = investigatedSources(q);
    assert.deepEqual(sources.map(s => s.file).sort(), ["B.java", "C.java"]);
    assert.deepEqual(sources.find(s => s.file === "B.java").cited, [], "intermediate is path, not cited evidence");
    // Changing the intermediate (the link between the anchor and C) selects the decision for review.
    const {plan} = hopPlan(hopDecision(q), hopMethod("d.B#mid()", ["a.leaf", "audit.log"], "b2"), hC, "B.java");
    assert.equal(plan.jobs.length, 1);
    assert.equal(plan.jobs[0].relatedContext.changedFile, "B.java");
});

test("the hop is part of the decision's stored dependency", async () => {
    const q = await hopDiscover(["M1.1", "M1.T1", "M1.T2"]);
    const deps = dependenciesFromInvestigation(q);
    assert.equal(deps.find(d => d.file === "C.java").via.symbol, hB.symbol);
    assert.equal("via" in deps.find(d => d.file === "B.java"), false);
    assert.deepEqual(JSON.parse(JSON.stringify(deps)), deps, "round-trips through decisions.json");
});
