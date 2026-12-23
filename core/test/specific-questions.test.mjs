import test from "node:test";
import assert from "node:assert/strict";
import { DependencyIndex } from "../dist/dependencies/DependencyIndex.js";
import { AgenticDiscoveryService } from "../dist/discovery/agent/AgenticDiscoveryService.js";
import { meetsExpectation, unspecific } from "../dist/discovery/SpecificQuestions.js";
import { dependenciesFromInvestigation } from "../dist/discovery/Provenance.js";
import { DecisionBuilder } from "../dist/memory/DecisionBuilder.js";

const root = "/project", file = root + "/SeniorDiscount.java";
/** boolean <name>(Customer customer) { return customer.getAge() <operator> <limit>; } */
const method = (owner, name, operator, limit) => ({
    symbol: `demo.${owner}#${name}(Customer)`, className: "demo." + owner, methodName: name, lineNumber: 6, annotations: [], unresolvedAnnotations: [],
    calls: ["customer.getAge"], hasBody: true, statementKinds: ["ReturnStmt"], modifiers: ["public"], returnType: "boolean", bodyFingerprint: name + operator + limit,
    semanticShape: ["BlockStmt", "  ReturnStmt", "    BinaryExpr: " + operator, "      MethodCallExpr", "        NameExpr", "          SimpleName: customer", "        SimpleName: getAge", "      IntegerLiteralExpr: " + limit],
    semanticShapeComplete: true, dataAccessComplete: true, businessFactsComplete: true, parameterNames: ["customer"], constants: [], annotationValues: [],
    dataAccesses: [{ key: "demo.Customer#age", mode: "READ", kind: "accessor-candidate", context: `customer.getAge() ${operator} <literal>`, contextWithValues: `customer.getAge() ${operator} ${limit}` }],
    behaviorFacts: [`Return: customer.getAge() ${operator} <literal>`], behaviorWithValues: [`Return: customer.getAge() ${operator} ${limit}`] });
const source = (path, ...methods) => ({ filePath: path, methods, contentFingerprint: "x", methodLinks: methods.map(m => ({ symbol: m.symbol, ownerType: m.className, methodName: m.methodName, arity: 1, varargs: false,
    calls: [{ targetType: "demo.Customer", methodName: "getAge", arity: 0 }] })) });
const applies = operator => method("SeniorDiscount", "applies", operator, 65);
const pass = source(root + "/TravelPass.java", method("TravelPass", "reduced", ">=", 60));
const output = (...methods) => ({ analysis: { detections: [], deploymentContext: null, sourceFacts: source(file, ...methods) }, memory: { schemaVersion: 1, decisions: [] }, verificationResults: [] });

const readers = { question: "Which other methods compare the age, and with which value?", name: "same-property", params: [{ name: "property", value: "demo.Customer#age" }],
    code: "function analyze(data, params) { return {answer: 'Other conditions', findings: data.methods.filter(m => m.symbol !== data.after.symbol && m.reads.includes(params.property)).map(m => m.owner + '#' + m.name + ': ' + code(nodes(m.tree, 'BinaryExpr')[0]))}; }" };
const option = (label, requirement, expected) => ({ label, requirement, expected, consequence: "Customers of 65 pay the wrong price." });
const precise = { anchor: "M1", case: "M1.C1", evidenceIds: ["M1.C2"], category: "eligibility", concernKey: "minimum-age", impact: "high", confidence: "high",
    question: "SeniorDiscount#applies now refuses a customer of 65 and accepts 66. Should age 65 get the discount?", explanation: "The comparison changed from >= to >.",
    options: [option("Yes, from 65", "SeniorDiscount#applies must return true for every customer aged 65 or older", "returns true"),
        option("No, from 66", "SeniorDiscount#applies must return true only for customers older than 65", "returns false")] };
const vague = { ...precise, question: "Should the eligibility check handle customers appropriately?" };

function scripted(functions, ...finals) {
    const prompts = { probe: [], final: [] };
    return { prompts, provider: { generate: async prompt => {
        const phase = prompt.startsWith("DevRecall will ask") ? "probe" : "final", list = phase === "probe" ? functions : finals;
        prompts[phase].push(prompt);
        const reply = list[Math.min(prompts[phase].length, list.length) - 1];
        if (reply instanceof Error) throw reply;
        return { questions: reply };
    } } };
}
const service = (provider, probe = {}, sources = [source(file, applies(">")), pass]) => new AgenticDiscoveryService(provider, { index: new DependencyIndex(root, sources), probe });
const quiet = async run => { const { log, warn } = console; console.log = console.warn = () => {}; try { return await run(); } finally { Object.assign(console, { log, warn }); } };
const ask = (provider, probe, sources, ...methods) => quiet(() => service(provider, probe, sources).generate(output(...(methods.length ? methods : [applies(">")])), root, [], [], 5));

test("a changed method is run, probed with generated code, and asked about with a concrete case", async () => {
    const { provider, prompts } = scripted([[readers]], [precise]), steps = [];
    const [question] = await ask(provider, { before: source(file, applies(">=")), onStep: step => steps.push(step) });
    assert.match(prompts.probe[0], /with customer\.getAge\(\) = 65: returns false/);
    assert.match(prompts.final[0], /Changed: with customer\.getAge\(\) = 65 the earlier version returns true, the current version returns false/);
    assert.match(prompts.final[0], /The method has just CHANGED/);
    assert.match(prompts.final[0], /Generated analysis \(unreviewed\): .*demo\.TravelPass#reduced: customer\.getAge\(\) >= 60/);
    assert.equal(steps.filter(step => step.code).length, 1);
    assert.deepEqual(question.detection.evidence.example, { inputs: "customer.getAge() = 65", result: "returns false" });
    // What the code does today is computed, never the model's guess.
    assert.match(question.question.options[0].currentCodeImpact, /does something else .* expects "returns true".*returns false/);
    assert.match(question.question.options[1].currentCodeImpact, /already does this/);
});

test("the answer is saved as one rule that can be read alone, with the example as evidence", async () => {
    const { provider } = scripted([[readers]], [precise]);
    const [question] = await ask(provider, {});
    const [answer] = question.question.options;
    const decision = new DecisionBuilder().build(question, { ...answer, reason: answer.requirement, intentConfirmed: true, condition: null }, root, output(applies(">")).analysis);
    assert.equal(decision.requirement, "SeniorDiscount#applies must return true for every customer aged 65 or older");
    assert.ok(decision.evidence.includes("Evidence: Example when decided: with customer.getAge() = 65 the method returns false; agreed outcome: returns true"));
    assert.ok(decision.semanticBaseline?.semanticShape);
});

test("a method that generated code found becomes a dependency when the question cites it", async () => {
    // T1 comes from the built-in lookup of the shared property, the generated finding follows it.
    const { provider, prompts } = scripted([[readers]], [{ ...precise, evidenceIds: ["M1.C1", "M1.T2", "M1.T1"] }]);
    const [question] = await ask(provider, {});
    assert.match(prompts.final[0], /"id":"M1\.T2","text":"Generated analysis/);
    assert.ok(dependenciesFromInvestigation(question).some(d => d.symbol === "demo.TravelPass#reduced(Customer)" && d.relationship === "investigated:method"));
});

test("a vague question is refused, corrected once, and never shown", async () => {
    const corrected = scripted([[readers]], [vague], [precise]);
    assert.equal((await ask(corrected.provider, {})).length, 1);
    assert.match(corrected.prompts.final[1], /Your last questions were refused[\s\S]*names no concrete detail/);
    const stubborn = scripted([[readers]], [vague]);
    assert.deepEqual(await ask(stubborn.provider, {}), []);
    assert.equal(stubborn.prompts.final.length, 2);
    const unsure = scripted([[readers]], [{ ...precise, confidence: "medium" }], [precise]);
    assert.equal((await ask(unsure.provider, {})).length, 1);
});

test("a changed method gets a question about the computed difference when the model asks nothing", async () => {
    // First run with qwen2.5-coder:14b: it returned an empty list for every method.
    const { provider, prompts } = scripted([[readers]], []), before = source(file, applies(">="));
    const [question] = await ask(provider, { before });
    assert.equal(question.question.question, 'SeniorDiscount#applies now decides with "customer.getAge() > 65" instead of "customer.getAge() >= 65". With customer.getAge() = 65, the earlier version returns true, and the current version returns false. Which behavior is intended?');
    assert.deepEqual(question.question.options.map(o => o.requirement), ['SeniorDiscount#applies must decide with "customer.getAge() > 65"; with customer.getAge() = 65 it returns false', 'SeniorDiscount#applies must decide with "customer.getAge() >= 65"; with customer.getAge() = 65 it returns true']);
    assert.match(question.question.options[0].currentCodeImpact, /already does this/);
    assert.equal(question.detection.evidence.writtenBy, "devrecall");
    assert.match(prompts.final[0], /Write 1 to 2 questions/);
    assert.doesNotMatch(prompts.final[0], /"questions":\[\]/);
    // Nothing changed: silence is accepted.
    assert.deepEqual(await ask(scripted([[readers]], []).provider, { before: source(file, applies(">")) }), []);
});

test("a failed function is corrected once; without any the computed cases still carry the question", async () => {
    const broken = { ...readers, code: "function analyze(data, params) { return data.nothing.length; }" };
    const { provider, prompts } = scripted([[broken], [readers]], [precise]);
    assert.equal((await ask(provider, {})).length, 1);
    assert.match(prompts.probe[1], /data\.nothing does not exist/);
    const offline = scripted([new Error("no answer")], [precise]);
    assert.equal((await ask(offline.provider, {})).length, 1);
});

test("changed methods come first, methods handled before are skipped, accessors are never asked about", async () => {
    const other = method("SeniorDiscount", "invited", ">=", 50), getter = { ...method("SeniorDiscount", "getAge", ">=", 1), calls: [] };
    const { provider } = scripted([[]], []), asked = [];
    const now = [other, getter, applies(">")], before = source(file, other, getter, applies(">="));
    await ask(provider, { before, onAsked: symbol => asked.push(symbol) }, undefined, ...now);
    assert.deepEqual(asked, [applies(">").symbol, other.symbol]);
    asked.length = 0;
    await ask(provider, { before, only: new Set([other.symbol]), onAsked: symbol => asked.push(symbol) }, undefined, ...now);
    assert.deepEqual(asked, [other.symbol]);
    asked.length = 0;
    await ask(provider, { before, maxMethods: 1, onAsked: symbol => asked.push(symbol) }, undefined, ...now);
    assert.deepEqual(asked, [applies(">").symbol]);
    asked.length = 0;
    let checks = 0;
    await ask(provider, { before, superseded: () => ++checks > 1, onAsked: symbol => asked.push(symbol) }, undefined, ...now);
    assert.deepEqual(asked, []);
});

test("a stopped model is an error, not an empty list", async () => {
    await assert.rejects(ask(scripted([new Error("down")], new Error("down")).provider, {}), /down/);
});

test("precise and vague wording", () => {
    const facts = ["Case: with order.getTotal() = 100: calls store.save(order) (example of this outcome)", "Call: store.save", "Business: Guard: order.getTotal() > LIMIT", "Constant used: LIMIT = 100"];
    const check = (question, ...rules) => unspecific(question, rules.map((requirement, i) => ({ label: "answer " + i, requirement })), facts, facts, { methodName: "submit", symbol: "demo.Orders#submit(Order)", parameterNames: ["order"] });
    const rules = ["Orders#submit must save orders of exactly 100", "Orders#submit must refuse orders of 100 or more"];
    assert.equal(check("Orders#submit saves an order of exactly 100. Should it?", ...rules), undefined);
    assert.equal(check("Should submit() call store.save before the total is above LIMIT?", ...rules), undefined);
    assert.equal(check("Should an order with a total of 100 be saved?", "Orders with a total of 100 must be saved", rules[1]), undefined);
    assert.match(check("Should large orders be saved?", ...rules), /names no concrete detail/);
    assert.match(check("Orders#submit saves an order of exactly 100. Should it?", "Orders#submit must handle 100 appropriately", rules[1]), /appropriately/);
    assert.match(check("Orders#submit saves an order of exactly 100. Should it?", "Yes", rules[1]), /cannot be read alone/);
    assert.match(check("Orders#submit saves an order of exactly 100. Should notifyCustomer run?", ...rules), /notifyCustomer/);
    assert.match(check("Orders#submit saves an order of exactly 100. Should it?", rules[0], rules[0]), /same requirement/);
});

test("expected outcomes are compared with the computed one only when both are clear", () => {
    assert.equal(meetsExpectation("returns 0", "returns 0.0"), true);
    assert.equal(meetsExpectation("returns 0", "It must return 5"), false);
    assert.equal(meetsExpectation("throws LimitException", "throws an LimitException"), true);
    assert.equal(meetsExpectation("throws LimitException", "returns true"), false);
    assert.equal(meetsExpectation("calls stock.reserve(cart), then bank.charge(cart)", "calls bank.charge(cart), then stock.reserve(cart)"), false);
    assert.equal(meetsExpectation("calls stock.reserve(cart), then bank.charge(cart)", "calls stock.reserve(cart), then bank.charge(cart)"), true);
    assert.equal(meetsExpectation("calls stock.reserve(cart)", "does not call stock.reserve(cart)"), undefined);
    assert.equal(meetsExpectation("returns true", "the discount applies"), undefined);
});

const earlier = { id: "DEC-1234", category: "eligibility", considerationId: "discovery:minimum-age", title: "From which age?", reason: "x", requirement: "SeniorDiscount#applies must return true for every customer aged 65 or older",
    source: { file: "SeniorDiscount.java", symbol: applies(">").symbol, fingerprint: "old", patternId: "AI_DISCOVERED_CONCERN" }, condition: null, consequence: "c", status: "accepted" };
const askAgain = (provider, probe) => quiet(() => { const saved = output(applies(">")); saved.memory.decisions.push(earlier); return service(provider, { before: source(file, applies(">=")), ...probe }).generate(saved, root, [], [], 5); });

test("a change that breaks an earlier decision asks whether it still holds or there is a new intent", async () => {
    const { provider, prompts } = scripted([[readers]], [precise]);
    const [first, second] = await askAgain(provider, { conflicting: new Set(["DEC-1234"]) });
    assert.match(first.question.question, /^You decided earlier: ".*65 or older"\. SeniorDiscount#applies now decides with "customer\.getAge\(\) > 65" instead of "customer\.getAge\(\) >= 65"\. With customer\.getAge\(\) = 65, .* Does that decision still hold\?$/);
    assert.deepEqual(first.question.options.map(o => [o.keepsEarlier ?? false, o.requirement]), [[true, earlier.requirement], [false, 'SeniorDiscount#applies must decide with "customer.getAge() > 65"; with customer.getAge() = 65 it returns false']]);
    assert.equal(first.detection.evidence.earlier.id, "DEC-1234");
    assert.match(prompts.final[0], /Earlier decision: SeniorDiscount#applies must return true/);
    // The model reused the concern of the accepted decision. After a change that is a new question.
    assert.match(second.question.considerationId, /^discovery:minimum-age-[0-9a-f]{6}$/);
});

test("the model can tie its question to an earlier decision, and one without a conflict is not forced", async () => {
    const tied = await askAgain(scripted([[readers]], [{ ...precise, earlier: "M1.E1" }]).provider, { conflicting: new Set(["DEC-1234"]) });
    assert.deepEqual(tied.map(q => q.detection.evidence.earlier?.id), ["DEC-1234"]);
    const free = await askAgain(scripted([[readers]], [precise]).provider, {});
    assert.deepEqual(free.map(q => q.detection.evidence.earlier), [undefined]);
});

test("a new intent retires the earlier decision, the same intent is confirmed", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises"), { tmpdir } = await import("node:os"), { join } = await import("node:path"), { DecisionStore } = await import("../dist/memory/DecisionStore.js");
    const folder = await mkdtemp(join(tmpdir(), "devrecall-replace-"));
    try {
        const store = new DecisionStore(folder), next = { ...earlier, id: "DEC-2", requirement: "SeniorDiscount#applies must return true only above 65" };
        await store.save(earlier);
        await store.confirmAgain("DEC-1234", "2026-12-23");
        assert.deepEqual((await store.load()).decisions[0].evidence, ["Evidence: Confirmed again: 2026-12-23"]);
        await store.replace(next, "DEC-1234");
        const { decisions } = await store.load();
        assert.deepEqual(decisions.map(d => [d.id, d.status]), [["DEC-1234", "superseded"], ["DEC-2", "accepted"]]);
        assert.ok(decisions[0].evidence.includes("Replaced by DEC-2"));
        await assert.rejects(store.replace({ ...next, id: "DEC-3" }, "DEC-missing"), /no longer exists/);
        assert.equal((await store.load()).decisions.length, 2);
    } finally { await rm(folder, { recursive: true, force: true }); }
});

test("a detail in plain words is specific, without any number", () => {
    const facts = ["Case: with any input: calls gateway.charge(cart), then inventory.reserve(cart) (the case that changed)"];
    const check = (question, ...rules) => unspecific(question, rules.map((requirement, i) => ({ label: "answer " + i, requirement })), facts, facts, { methodName: "checkout", symbol: "demo.CheckoutService#checkout(Cart)", parameterNames: ["cart"] });
    const rules = ["Stock must be reserved before the customer is charged, so that nobody pays for something that is sold out", "The customer must be charged before stock is reserved"];
    assert.equal(check("The customer is charged before the stock is reserved. What is this order meant to protect?", ...rules), undefined);
    assert.match(check("Is the order of steps right?", ...rules), /names no concrete detail/);
});

test("a rule is tested on the runs of both versions", async () => {
    const { untrue } = await import("../dist/discovery/AnswerCheck.js");
    const cases = [["total = 12, weight = 100", "returns 12", "returns 5"], ["total = 50, weight = 20", "returns 0", "returns 0"], ["total = 100, weight = 21", "returns 12", "returns 0"]].map(([inputs, result, before]) => ({ inputs, result, before, note: "" }));
    const probed = { cases, changes: ["x"], constants: ["Constant used: HEAVY = 20"], earlier: [], findings: [] };
    const check = (at, earlier, ...rules) => untrue("DeliveryFee#fee?", rules.map((requirement, i) => ({ label: "answer " + i, requirement })), cases[at], earlier, probed, { methodName: "fee" }, "M1");
    const free = "DeliveryFee#fee must return 0 for every total of 50 or more", heavy = "DeliveryFee#fee must return 12 for every weight above 20";
    assert.equal(check(2, true, free, heavy), undefined);
    assert.match(check(2, true, "DeliveryFee#fee must return 0 for every weight of 21 or more", heavy), /not true for fee: with total = 12, weight = 100 it returns 12, and before the change it returns 5/);
    assert.match(check(1, true, free, heavy), /same as before the change.*M1\.C1, M1\.C3/);
    assert.match(check(2, false, "DeliveryFee#fee must return 12", heavy), /Name the condition/);
    // Conditions in other words cannot be tested, so they are not refused.
    assert.equal(check(2, false, "DeliveryFee#fee must return 0 when the customer is a member", heavy), undefined);
    assert.match(untrue("Is this meant exactly at the weight limit?", [{ label: "Yes", requirement: heavy }, { label: "No", requirement: free }], cases[2], false, probed, { methodName: "fee" }, "M1"), /HEAVY = 20/);
});
