import test from "node:test";
import assert from "node:assert/strict";
import { DecisionBuilder, linkDependencies, notInCodeYet } from "../dist/api.js";
import { PromptBuilder } from "../dist/ai/PromptBuilder.js";
import { methodText, scopeOf, withoutCollectors } from "../dist/semantic/DecisionScope.js";

const method = (name, lines, more = {}) => ({ className: "demo.Desk", methodName: name, symbol: `demo.Desk#${name}(Order)`, lineNumber: 1, calls: [], annotations: [], unresolvedAnnotations: [], behaviorWithValues: lines, businessFactsComplete: true, hasBody: true, ...more });
const pay = method("pay", ["Guard: order.isConfirmed()", "Invocation: payments.charge(order) [inside if order.isConfirmed()]", "Invocation: orders.save(order)"]);
const question = (options, process, evidence = {}) => ({ discoveryOrigin: "ai-discovered", detection: { category: "money", patternId: "AI_DISCOVERED_CONCERN", filePath: "/p/Desk.java", symbol: pay.symbol, evidence: { methodFingerprint: "sha256:x", citations: ["Call: payments.charge"], process, ...evidence } },
    question: { considerationId: "discovery:x", question: "Who is charged?", explanation: "Money is involved.", options } });
const build = (asked, option, facts = pay) => new DecisionBuilder().build(asked, { label: option.label, reason: option.requirement, requirement: option.requirement, consequence: "c", currentCodeImpact: "", intentConfirmed: true, condition: null, ...(option.expected ? { expected: option.expected } : {}) }, "/p", { detections: [], sourceFacts: { filePath: "/p/Desk.java", methods: [facts] } });
const only = { label: "Only confirmed orders", requirement: "Desk#pay must call payments.charge only if order.isConfirmed(). Reason: Nobody pays by accident.", consequence: "c", version: "earlier" };
const all = { label: "Every order", requirement: "Desk#pay must call payments.charge for every order", consequence: "c", version: "current" };
const process = { concern: "Who pays", investigation: [], behavior: [{ inputs: "order.isConfirmed() = true", result: "calls payments.charge(order), then orders.save(order)" }, { inputs: "order.isConfirmed() = false", result: "calls orders.save(order)" }] };

test("the baseline says what the code did, and the requirement stays what was decided", () => {
    const asked = question([only, all], process), [old, now] = [build(asked, only), build(asked, all)];
    assert.deepEqual([old, now].map(d => d.contract.baseline.assessment), ["violated", "satisfied"]);
    assert.deepEqual([old, now].map(notInCodeYet), [true, false]);
    assert.equal(old.status, "accepted");
    assert.deepEqual(old.contract.discovery.behavior.map(row => row.happens), [true, false]);
    // Without a run nobody knows, whatever the model wrote.
    assert.equal(build(question([{ ...only, version: undefined }, all], process), { ...only, version: undefined }).contract.baseline.assessment, "satisfied", "exactly this condition stands there");
    const said = { ...only, requirement: "Nobody pays by accident.", version: undefined };
    assert.equal(build(question([said, all], { ...process, fits: { [said.label]: true } }), said).contract.baseline.assessment, "unknown");
    const seen = { ...said, expected: "returns 3" };
    assert.equal(build(question([seen, all], process, { example: { inputs: "a = 1", result: "returns 3" } }), seen).contract.baseline.assessment, "satisfied");
    assert.equal(build(question([seen, all], process, { example: { inputs: "a = 1", result: "returns 4" } }), seen).contract.baseline.assessment, "violated");
});

test("nothing is made up for a decision without this information", () => {
    const decision = build(question([only, all], undefined), only);
    assert.equal("contract" in decision, false);
    linkDependencies(decision);
    assert.equal("contract" in decision, false);
    assert.equal(notInCodeYet(decision), false);
    // Links are only written when the methods around it are known.
    const recorded = build(question([only, all], process), only);
    linkDependencies(recorded);
    assert.equal("links" in recorded.contract, false);
    // An answer in the developer's own words is one more alternative, not one of those that were offered.
    const own = build(question([only, all], process), { label: "Own", requirement: "Desk#pay must call payments.charge(order) at most once" });
    assert.deepEqual(own.contract.discovery.alternatives.map(item => item.selected), [false, false, true]);
    assert.equal(own.contract.intent.rationale, undefined);
});

test("statements are found for any kind of rule, and an uncertain one is marked", () => {
    const subjects = (rule, detail, facts = pay) => { const scope = scopeOf(facts, rule, detail); return [scope.resolved, ...scope.subjects.map(step => step.action)]; };
    assert.deepEqual(subjects("Desk#pay must call orders.save(order) after payments.charge"), [true, "payments.charge(order)", "orders.save(order)"]);
    // A rule in business words is about the code the question was about.
    assert.deepEqual(subjects("Nobody pays twice.", "payments.charge(order)"), [true, "payments.charge(order)"]);
    assert.deepEqual(subjects("Nobody pays twice."), [false]);
    assert.deepEqual(subjects("Desk#pay must call gateway.refund(order)"), [false]);
    const guarded = method("run", ["Guard: !lock.tryLock()", "Return: void [inside if !lock.tryLock()]", "Invocation: jobs.start(job)", "Invocation: lock.unlock() [inside finally]"]);
    assert.deepEqual(scopeOf(guarded, "Desk#run must call jobs.start only if lock.tryLock() is true").subjects, [{ key: "jobs.start(", action: "jobs.start(job)", when: ["lock.tryLock()"] }]);
    assert.equal(scopeOf({ ...pay, businessFactsComplete: false }, only.requirement).resolved, false);
    const text = 'class Desk {\n    void pay(Order order) { }\n\n    void pay(Order order, int times) {\n        log("}"); // }\n        if (times > 0) { charge(); }\n    }\n}\n';
    assert.deepEqual(methodText(text, { methodName: "pay", symbol: "demo.Desk#pay(Order,int)", lineNumber: 1 }), { text: 'void pay(Order order, int times) {\n    log("}"); // }\n    if (times > 0) { charge(); }\n}', startLine: 4, endLine: 7 });
});

test("rewards that end up in one list are separate decisions", () => {
    const up = "report.getFood() > last.getFood()", clean = "report.isClean()", awards = { ...pay, behaviorFacts: ["Local initialization: awards = new ArrayList<>()", "Guard: last == null", "Invocation: awards.add(Reward.REPORT) [inside if last == null]", "Return: awards [inside if last == null]",
        `Guard: ${up}`, `Invocation: awards.add(Reward.FILLED) [inside if ${up}]`, `Guard: ${clean}`, `Invocation: awards.add(Reward.CLEANED) [inside if ${clean}]`, "Return: awards"], behaviorWithValues: undefined, businessFactsComplete: true };
    const of = (rule, detail) => scopeOf(awards, "Rules#awards must " + rule, detail), actions = scope => scope.subjects.map(step => step.action);
    // The rule names only the condition, which the returned list has in its history too.
    for (const rule of [`reward people only if report.getFood() is above last.getFood()`, "reward an increase of food"]) {
        const scope = of(rule, `if (${up}) { awards.add(Reward.FILLED); }`);
        assert.deepEqual([actions(scope), scope.collectedIn], [["awards.add(Reward.FILLED)"], ["return awards"]], rule);
    }
    // Only a decision that connects them covers more than one.
    assert.deepEqual(actions(of("call awards.add for every case that applies, so Reward.FILLED and Reward.CLEANED can come together")), ["awards.add(Reward.FILLED)", "awards.add(Reward.CLEANED)"]);
    // The early return is over before the others are added.
    assert.deepEqual(of("return awards", "return awards;").subjects.map(step => step.feeds.length), [2, 4]);
    // A scope saved earlier is narrowed when it is read, and one about the list alone stays.
    const step = (action, feeds) => ({ key: action, action, when: [], ...(feeds ? { feeds } : {}) }), list = step("return awards", [`awards.add(Reward.FILLED) when ${up}`]), saved = { resolved: true, subjects: [list, step("awards.add(Reward.FILLED)"), list], inputs: [], data: [], others: [] };
    assert.deepEqual([actions(withoutCollectors(saved)), withoutCollectors(saved).collectedIn], [["awards.add(Reward.FILLED)"], ["return awards"]]);
    assert.equal(withoutCollectors({ ...saved, subjects: [list] }).subjects.length, 1);
});

test("the code in a decision never goes into the prompt that may reach a cloud provider", () => {
    const decision = build(question([only, all], { ...process, code: "payments.charge(order)" }), only), detection = { category: "x", patternId: "y", filePath: "/p/Desk.java", symbol: "s", evidence: {} };
    const prompt = new PromptBuilder().build(detection, { analysis: { deploymentContext: null }, memory: { decisions: [decision] }, verificationResults: [] }, {}, []);
    assert.ok(prompt.includes(decision.id) && !prompt.includes('"contract"') && !prompt.includes('"discoveryContext"') && !prompt.includes("Who pays"));
});
