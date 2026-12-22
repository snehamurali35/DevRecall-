import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PromptBuilder } from "../dist/ai/PromptBuilder.js";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { planDependencyReviews } from "../dist/dependencies/DependencyReview.js";
import { methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";
import { DecisionStore } from "../dist/memory/DecisionStore.js";
import { addRecordedValues } from "../dist/memory/ValueBackfill.js";
import { runAnalysis } from "../dist/semantic/AnalysisSandbox.js";
import { compareExpr, parseExpr } from "../dist/semantic/LogicModel.js";
import { captureSemanticBaseline, planSemanticReviews, semanticFacts } from "../dist/semantic/SemanticEvidence.js";
import { recordedWithValues, shorten, withoutValues } from "../dist/semantic/ShownValues.js";

const ROOT = "/project";
/** boolean allows(int size) { return size <= <limit> && size < Paging.MAX; }, with MAX_SIZE as an own constant. */
const method = ({ limit = 20, own = "100", body = "h1" } = {}) => ({
    symbol: "Policy#allows(int)", className: "Policy", methodName: "allows", lineNumber: 3, annotations: [], unresolvedAnnotations: [], calls: [],
    hasBody: true, statementKinds: ["ReturnStmt"], modifiers: [], returnType: "boolean", bodyFingerprint: body, semanticShapeComplete: true,
    semanticShape: ["BlockStmt", "  ReturnStmt", "    BinaryExpr: <=", "      NameExpr", "        SimpleName: size", "      IntegerLiteralExpr: " + limit],
    dataAccesses: [], behaviorFacts: ["Return: size <= REDACTED_LITERAL"], dataAccessComplete: true, businessFactsComplete: true, parameterNames: ["size"],
    behaviorWithValues: ["Return: size <= " + limit], annotationValues: [],
    constants: [{ name: "MAX_SIZE", key: "demo.Policy#MAX_SIZE", value: own }, { name: "Paging.MAX", key: "demo.Paging#MAX", value: null }]
});
const source = (m, file = "Policy.java") => ({ filePath: path.join(ROOT, file), methods: [m], constants: [],
    methodLinks: [{ symbol: m.symbol, ownerType: "demo.Policy", methodName: "allows", arity: 1, varargs: false, calls: [] }] });
const paging = value => ({ filePath: path.join(ROOT, "Paging.java"), methods: [], methodLinks: [], constants: [{ key: "demo.Paging#MAX", value, lineNumber: 4 }] });
const output = (facts, decisions = []) => ({ analysis: { detections: [], deploymentContext: null, sourceFacts: facts }, memory: { schemaVersion: 1, decisions }, verificationResults: [] });
const decide = (m, dependencies = []) => ({ id: "DEC-1", category: "limit", title: "Limit", reason: "At most 20", requirement: "At most 20", condition: null,
    consequence: "Too many", status: "accepted", dependencies, evidence: ["Evidence: [M1.F1] Policy.java · size <= 20"],
    source: { file: "Policy.java", symbol: m.symbol, fingerprint: methodFingerprint(m), patternId: "AI_DISCOVERED_CONCERN" },
    semanticBaseline: captureSemanticBaseline(output(source(m)).analysis, path.join(ROOT, "Policy.java"), m.symbol) });
const review = (d, m) => planSemanticReviews(output(source(m), [d]), ROOT, path.join(ROOT, "Policy.java"));

test("values do not change the fingerprint of decisions that are already saved", () => {
    const now = { ...method(), dataAccesses: [{ key: "demo.A#b", mode: "READ", kind: "accessor-candidate", context: "a.b(REDACTED_LITERAL)", contextWithValues: "a.b(5)" }] };
    assert.equal(methodFingerprint(now), methodFingerprint(withoutValues(now)));
    assert.ok(!JSON.stringify(withoutValues(now)).match(/20|100|a\.b\(5\)/));
});

test("a changed number is reviewed with both values", () => {
    const [job] = review(decide(method()), method({ limit: 30, body: "h2" })).jobs;
    assert.ok(job.evidence.some(fact => fact.kind === "delta" && fact.text.includes("was size <= 20 in the recorded version, now size <= 30")));
});

test("a constant outside the method starts a review although the method is the same", () => {
    const d = decide(method()), plan = review(d, method({ own: "1000" }));
    assert.deepEqual(plan.jobs[0].evidence.filter(fact => fact.kind === "delta").map(fact => fact.text),
        ["Constant changed: MAX_SIZE was 100 in the recorded version, now 1000 in the current version"]);
    assert.equal(review(d, method()).jobs.length, 0);
    assert.notEqual(plan.jobs[0].snapshotKey, review(d, method({ own: "500" })).jobs[0].snapshotKey, "Another value is another review");
});

test("a constant in another file is remembered, reviewed at its declaration, and never reported as unavailable", async () => {
    const m = method(), before = new DependencyIndex(ROOT, [source(m), paging("50")]);
    const d = decide(m, before.captureConstants("Policy.java", m.symbol));
    assert.equal(d.dependencies.length, 1);
    const plan = value => planDependencyReviews(output(paging(value), [d]), new DependencyIndex(ROOT, [source(m), paging(value)]), path.join(ROOT, "Paging.java"));
    assert.equal(plan("50").jobs.length + plan("50").unavailable.length, 0);
    const { jobs: [job], unavailable } = plan("500");
    assert.equal(unavailable.length, 0);
    assert.match(job.evidence.find(fact => fact.kind === "delta").text, /Paging\.MAX was 50 in the recorded version, now 500/);
    const { locateHistoricalMethod } = await import("../dist/semantic/HistoricalLocation.js");
    assert.equal(locateHistoricalMethod(paging("500"), ROOT, path.join(ROOT, "Paging.java"), job).lineNumber, 4);
});

test("a decision saved without values reports no invented change, and can be given them only while its code is unchanged", async () => {
    const old = decide(withoutValues(method()));
    assert.equal(recordedWithValues(old.semanticBaseline.facts), false);
    const [job] = review(old, method({ body: "h2", own: "7" })).jobs;
    assert.equal(job.hasVisibleChange, false);
    assert.ok(!JSON.stringify(job.evidence).includes("size <= 20"));

    const index = m => new DependencyIndex(ROOT, [source(m), paging("50")]);
    const kept = addRecordedValues([old], index(method({ limit: 30, body: "h2" })));
    assert.deepEqual([kept.filled, kept.changed, kept.decisions[0]], [[], ["DEC-1"], old]);
    const { decisions: [filled] } = addRecordedValues([old], index(method()));
    assert.deepEqual(filled, { ...decide(method(), index(method()).captureConstants("Policy.java", old.source.symbol)), dependencies: filled.dependencies });
    assert.equal(filled.dependencies.length, 1);
    assert.deepEqual(addRecordedValues([filled], index(method())).filled, [], "Running it twice changes nothing");

    const root = await mkdtemp(path.join(tmpdir(), "devrecall-values-"));
    try {
        await writeFile(path.join(root, "decisions.json"), JSON.stringify({ schemaVersion: 1, decisions: [old] }));
        await new DecisionStore(root).update(decisions => addRecordedValues(decisions, index(method())).decisions);
        assert.deepEqual(JSON.parse(await readFile(path.join(root, "decisions.json"), "utf8")).decisions, [JSON.parse(JSON.stringify(filled))]);
    } finally { await rm(root, { recursive: true, force: true }); }
});

test("recorded code facts stay out of the question prompt, which may go to a cloud model", () => {
    const prompt = new PromptBuilder().build({ symbol: "x" }, output(source(method()), [decide(method())]), {}, {});
    assert.ok(prompt.includes("At most 20"), "The decision itself is kept");
    assert.ok(!/size <= 20|IntegerLiteralExpr|MAX_SIZE/.test(prompt));
});

test("conditions with values: impossible combinations are not reported as a difference", () => {
    const { witness } = compareExpr(parseExpr("!`percent > 20`"), parseExpr("!`percent > 30`"));
    assert.deepEqual(Object.fromEntries(witness), { "percent > 20": true, "percent > 30": false });
    const both = '`role.equals("ADMIN")` && `role.equals("VIEWER")`';
    assert.equal(compareExpr(parseExpr(both), parseExpr("false")).outcome, "same");
});

test("shortened texts that differ stay different", () => {
    const a = "x".repeat(300) + "1", b = "x".repeat(300) + "2";
    assert.notEqual(shorten(a, 260), shorten(b, 260));
    assert.equal(shorten(a, 260).length, 260);
});

test("generated code runs methods with their real numbers, texts and constants", async () => {
    const shape = ["BlockStmt", "  IfStmt", "    BinaryExpr: >", "      NameExpr", "        SimpleName: size", "      NameExpr", "        SimpleName: MAX_SIZE",
        "    ReturnStmt", "      StringLiteralExpr: \"too large\"", "  ReturnStmt", "    MethodCallExpr", "      NameExpr", "        SimpleName: role",
        "      SimpleName: equals", "      StringLiteralExpr: \"ADMIN\""];
    const m = { symbol: "Policy#allows(int)", name: "allows", calls: [], facts: [], shape, constants: { MAX_SIZE: "100" } };
    const result = await runAnalysis(`function analyze(data) {
        const f = values => String(run(data.after, values).returned);
        return {answer: "values", findings: [f({size: 101}), f({size: 5, role: "ADMIN"}), "x" + f({size: 100, role: "GUEST"}), "y" + f({size: 101, MAX_SIZE: 500, role: "ADMIN"})]};
    }`, { requirement: "", before: null, after: m, delta: [], methods: [], truncated: false }, {});
    assert.deepEqual(result.result?.findings ?? result, ["too large", "true", "xfalse", "ytrue"]);
    assert.ok(semanticFacts(method()).includes("Constant used: MAX_SIZE = 100"));
});
