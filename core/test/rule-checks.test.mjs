import test from "node:test";
import assert from "node:assert/strict";
import { checkRule, limitsIn, normalizeRule, rulePreviews, runGrounded } from "../dist/semantic/AnalysisSandbox.js";
import { SemanticReviewService } from "../dist/semantic/SemanticReviewService.js";

// ---- Small syntax trees, written like Java ----------------------------------------------------
const indent = lines => lines.map(line => "  " + line);
const node = (type, ...children) => [type, ...children.flatMap(indent)];
const name = text => node("NameExpr", ["SimpleName: " + text]);
const num = value => ["IntegerLiteralExpr: " + value];
const op = (sign, a, b) => node("BinaryExpr: " + sign, a, b);
const invoke = (target, method, ...args) => node("MethodCallExpr", name(target), ["SimpleName: " + method], ...args);
const act = (...args) => node("ExpressionStmt", invoke(...args));
const block = (...statements) => node("BlockStmt", ...statements);
const give = value => node("ReturnStmt", value);
const when = (condition, then) => node("IfStmt", condition, then);

const version = (symbol, shape) => ({ symbol, name: symbol.split("#")[1].split("(")[0], calls: [], facts: [], constants: {}, shape });
const method = (symbol, shape, parameters, more = {}) => ({ file: "A.java", symbol, owner: symbol.split("#")[0], name: symbol.split("#")[1].split("(")[0],
    annotations: [], calls: [], returnType: "void", shape, parameters, constants: {}, reads: [], writes: [], ...more });
const project = (symbol, parameters, before, after, others = [], requirement = "") => ({ requirement, before: version(symbol, before), after: version(symbol, after),
    delta: [], truncated: false, methods: [method(symbol, after, parameters, { returnType: "int" }), ...others] });

const fee = (before, after) => project("demo.Fee#fee(int, int)", ["total", "weight"], before, after, [], "Orders of 50 or more are free.");
const free = block(when(op(">=", name("total"), num(50)), give(num(0))), give(num(5)));
const heavyPays = block(when(op(">", name("weight"), num(20)), give(num(12))), when(op(">=", name("total"), num(50)), give(num(0))), give(num(5)));
const smallHeavyPays = block(when(op(">=", name("total"), num(50)), give(num(0))), when(op(">", name("weight"), num(20)), give(num(12))), give(num(5)));
const RULE = "values.total < 50 || result.returned === 0";

test("a rule is decided by running both versions, on inputs the model never chose", async () => {
    const broken = await checkRule(RULE, fee(free, heavyPays));
    assert.equal(broken.kind, "broken");
    assert.equal(broken.example.before, "returns 0");
    assert.equal(broken.example.after, "returns 12");
    assert.equal((await checkRule(RULE, fee(free, smallHeavyPays))).kind, "holds");
});

test("rules that say nothing about the change are refused with a reason", async () => {
    const why = async (rule, data = fee(free, heavyPays), then) => (await checkRule(rule, data, then)).why;
    assert.match(await why("values.total >= 0"), /stays true whatever the changed method does/);
    assert.match(await why("result.returned === 7"), /false for the recorded version too.*returns 0/);
    assert.match(await why("values.cost < 50 || result.returned === 0"), /values\["cost"\] does not exist\. Names that do: "total", "weight"/);
    assert.match(await why("result.status === 1"), /result\.status does not exist/);
    assert.match(await why("result.returned"), /must give true or false, not/);
    assert.match(await why("other.returned === 1"), /then must name the method/);
    assert.match(await why("result.returned === 0", undefined, "demo.Nope#nope"), /not a method in relatedMethods/);
    assert.match(await why("loadOrder(1) === 1"), /only values, result, other and Math/);
    assert.match(await why("const a = 1; a === 1"), /one JavaScript expression/);
    assert.match(await why("while(true){}"), /one expression/);
    assert.match(await why(RULE, fee(free, block(when(op(">=", name("total"), num(50)), give(num(0))), give(num(5))))), /same results on every input/);
});

test("a rule about what must not be called can fail, so it counts", async () => {
    const ship = guard => block(...(guard ? [when(node("UnaryExpr: !", invoke("order", "isPaid")), give(num(0)))] : []), act("carrier", "send", name("order")), act("log", "write", name("order")));
    const data = after => project("demo.Ship#ship(Order)", ["order"], ship(true), after);
    const rule = 'values["order.isPaid()"] || !result.calls.some(c => c.startsWith("carrier.send"))';
    assert.equal((await checkRule(rule, data(ship(false)))).kind, "broken");
    const extraLog = block(when(node("UnaryExpr: !", invoke("order", "isPaid")), give(num(0))), act("carrier", "send", name("order")), act("audit", "write", name("order")));
    assert.equal((await checkRule(rule, data(extraLog))).kind, "holds");
});

test("the other method runs on the state left, also when it calls the object by another name", async () => {
    const key = ["demo.Item#stock"], set = (owner, sign, amount) => block(act(owner, "setStock", op(sign, invoke(owner, "getStock"), amount)));
    const packs = owner => op("*", name("quantity"), invoke(owner, "getPack"));
    const release = shape => method("demo.Release#release(Item, int)", shape, ["product", "quantity"], { reads: [...key, "demo.Item#pack"], writes: key });
    const data = back => { const made = project("demo.Reserve#reserve(Item, int)", ["item", "quantity"], set("item", "-", name("quantity")), set("item", "-", packs("item")), [release(back)]);
        Object.assign(made.methods[0], { reads: [...key, "demo.Item#pack"], writes: key }); return made; };
    const rule = 'other.state["item.getStock()"] === values["item.getStock()"]';
    assert.equal((await checkRule(rule, data(set("product", "+", name("quantity"))), "demo.Release#release")).kind, "broken");
    assert.equal((await checkRule(rule, data(set("product", "+", packs("product"))), "demo.Release#release")).kind, "holds");
    const [shown] = await rulePreviews(data(set("product", "+", packs("product"))), ["demo.Release#release"]);
    assert.equal(shown.other.state["item.getStock()"], 100);
});

test("rules are accepted the way models write them", () => {
    assert.equal(normalizeRule("return values.item.getStock() == 5;").replace(/\s/g, ""), '__same(values["item.getStock()"],5)');
    assert.equal(normalizeRule("(values, result, other) => result.returned >= 0"), "result.returned >= 0");
    assert.match(normalizeRule('result.state["o.getStatus()"] === Status.PAID'), /"Status\.PAID"/);
    // Text is never rewritten, and brackets after an operand stay where they are.
    assert.equal(normalizeRule('result.calls.filter(c => c === "a == b").length === 0').replace(/\s/g, ""), '__same(result.calls.filter(c=>__same(c,"a==b")).length,0)');
    assert.equal(normalizeRule("Math.abs(result.returned - 1) < 0.01"), "Math.abs(result.returned - 1) < 0.01");
});

test("real run: a rule with bare parameter names is understood, and one that ignores the other method is sent back", async () => {
    const key = ["demo.Item#available"], reads = [...key, "demo.Item#packSize"], left = op("-", invoke("item", "getAvailable"), name("quantity"));
    const packs = op("*", name("quantity"), invoke("item", "getPackSize")), put = value => block(act("item", "setAvailable", value));
    const data = project("demo.Reserve#reserve(Item, int)", ["item", "quantity"], put(left), put(op("-", invoke("item", "getAvailable"), packs)),
        [method("demo.Release#release(Item, int)", put(op("+", invoke("item", "getAvailable"), name("quantity"))), ["item", "quantity"], { reads, writes: key })]);
    Object.assign(data.methods[0], { reads, writes: key });
    // Both rules are qwen's own. The first describes the new code: accepting it would call a real conflict harmless.
    const first = "result.state['item.getAvailable()'] + quantity * item.getPackSize() === values['item.getAvailable()']";
    assert.match((await checkRule(first, data, "demo.Release#release")).why, /does not say what must be true of it\. Use other/);
    assert.match((await checkRule(first, data)).why, /only repeats the new calculation/);
    assert.match((await checkRule(first.replace("result", "other"), data, "demo.Release#release")).why, /false for the recorded version too/);
    assert.equal((await checkRule("other.state['item.getAvailable()'] - item.getAvailable() === quantity - quantity", data, "demo.Release#release")).kind, "broken");
    assert.match(normalizeRule("result.calls.some(quantity => quantity === 'a') && item.getX() > 1", ["quantity"]), /some\(quantity =>.*values\["item\.getX\(\)"\] > 1/);
    // Its function read run().state and gave the property's own name.
    const run = await runGrounded(`function analyze(data) { const v = {available: 100, packSize: 20, quantity: 5}; const a = run(data.before, v), b = run(data.after, v);
        return {answer: "x", findings: [data.after.name + " " + a.state["item.getAvailable()"] + " then " + b.state["item.getAvailable()"]]}; }`, data, {});
    assert.deepEqual(run.result?.findings, ["reserve 95 then 0"], run.error);
});

test("real run: values given as Java-like objects reach the method, and params used as objects get a usable hint", async () => {
    const symbol = "demo.Reserve#left(Item)", left = give(op("-", invoke("item", "getStock"), num(1)));
    const data = project(symbol, ["item"], block(left), block(give(invoke("item", "getStock"))));
    const nested = await runGrounded(`function analyze(data) { const v = {item: {getStock: () => 9}}; const a = run(data.before, v), b = run(data.after, v);
        return {answer: "x", findings: [data.after.name + " " + a.returned + " then " + b.returned]}; }`, data, {});
    assert.deepEqual(nested.result.findings, ["left 8 then 9"]);
    const objects = await runGrounded("function analyze(data, params) { return {answer: 'x', findings: [String(params.item.getStock())]}; }", data, { item: "demo.Item" });
    assert.match(objects.error, /not Java objects.*run\(data\.after/);
});

// ---- The verdict ------------------------------------------------------------------------------
async function review(after, rules, verdicts, extra = {}) {
    const prompts = [], shape = v => ({ facts: [], shape: v }); let round = 0, reviews = 0;
    const provider = { generate: async (prompt, schema) => {
        prompts.push(prompt);
        if (schema.properties.enough) {
            const code = rules[round++];
            return code ? { enough: false, missing: "m", questions: [{ question: "Still free?", check: "rule", call: "none", assume: [], name: "", params: [], then: "none", code }] } : { enough: true, missing: "", questions: [] };
        }
        const [status, ids] = verdicts[Math.min(reviews++, verdicts.length - 1)];
        return { results: [{ reviewId: "J1", decisionId: "DEC-1", confidence: "high", needsOtherCode: "no", requirementTopic: "t", changeAffectsTopic: "yes", status, evidenceIds: ids, explanation: "x", consequence: "y", ...extra }] };
    } };
    const job = { decision: { id: "DEC-1", category: "business-rule", title: "t", reason: "Orders of 50 or more are free.", requirement: "Orders of 50 or more are free.", dataKeys: [],
        source: { file: "Fee.java", symbol: "demo.Fee#fee(int, int)" } }, file: "Fee.java", symbol: "demo.Fee#fee(int, int)", snapshotKey: "k", baselineKind: "recorded-method-facts", hasVisibleChange: true,
        evidence: [{ id: "C1", kind: "current", text: "Business: Return: 12" }, { id: "D1", kind: "delta", text: "Statement changed: was a in the recorded version, now b in the current version" }],
        versions: { before: shape(free), after: shape(after) } };
    for await (const outcome of new SemanticReviewService(provider, {}).reviewWithRecovery([job])) return { ...outcome, prompts };
}
const NONE = "no-conflict-observed", CONFLICT = "potential-conflict";

test("a broken rule stops a wrong 'no conflict'", async () => {
    const corrected = await review(heavyPays, [RULE], [[NONE, []], [NONE, ["P1"]], [CONFLICT, ["P1", "P2"]]]);
    assert.equal(corrected.result?.status, "POTENTIAL_CONFLICT", corrected.failure);
    assert.match(corrected.prompts.at(-1), /you saw no conflict, but the executed check P2 shows/);
    const insists = await review(heavyPays, [RULE], [[NONE, []], [NONE, ["P1"]]]);
    assert.equal(insists.result.status, "UNKNOWN");
    assert.equal(insists.result.needsReview, true);
});

test("a rule that holds questions a conflict once, and never lets it stand as confirmed", async () => {
    const corrected = await review(smallHeavyPays, [RULE], [["insufficient-evidence", []], [CONFLICT, ["C1", "D1"]], [NONE, ["P2"]]]);
    assert.equal(corrected.result?.status, "NO_CONFLICT_OBSERVED", corrected.failure);
    const insists = await review(smallHeavyPays, [RULE], [["insufficient-evidence", []], [CONFLICT, ["C1", "D1"]]]);
    assert.equal(insists.result.status, "UNKNOWN");
    assert.match(insists.result.explanation, /not confirmed because the current code obeyed the rule/);
});

test("limits are read from the requirement in both directions", () => {
    const read = text => limitsIn(text).map(({ op, n }) => op + n).join();
    assert.equal(read("Orders of 50 or more are always delivered free."), ">=50");
    assert.equal(read("A discount is never more than 20 percent."), ">20");
    assert.equal(read("A payment is retried at most three times."), "<=3");
    assert.equal(read("No more than 100 reports per page, and at least 1."), ">=1,<=100");
    assert.equal(read("Orders under 10 pay a fee."), "<10");
    assert.equal(read("Refund 2 invoices."), "");
});

test("real run: a conflict claimed for cases the change does not touch is tested before it is shown", async () => {
    const wrong = [CONFLICT, ["J1.C1", "J1.D1"]];
    // qwen's own claim in this case: 'no longer checks total >= 50'. It is told what was computed.
    const cleared = await review(smallHeavyPays, [RULE], [wrong, [NONE, ["P2"]]]);
    assert.equal(cleared.result?.status, "NO_CONFLICT_OBSERVED", cleared.failure ?? cleared.result.explanation);
    assert.match(cleared.prompts[1], /A first review says the change broke the requirement/);
    assert.match(cleared.prompts.at(-1), /with total >= 50 both versions behave the same.*\(limit unaffected\)/);
    // Without any usable rule the limit alone is enough to ask again.
    assert.equal((await review(smallHeavyPays, [], [wrong, [NONE, ["P2"]]])).result.status, "NO_CONFLICT_OBSERVED");
    const insists = await review(smallHeavyPays, [RULE], [wrong, [CONFLICT, ["C1", "D1"]]]);
    assert.equal(insists.result.needsReview, true);
    // A real conflict is confirmed by the rule, without a second review that could talk it away.
    const real = await review(heavyPays, [RULE], [wrong, [NONE, ["P1"]]]);
    assert.equal(real.result.status, "POTENTIAL_CONFLICT");
    assert.equal(real.prompts.length, 2);
    assert.match(real.result.evidence[0].text, /\(rule broken\)$/);
    // A bad rule leaves the reported conflict as it was.
    assert.equal((await review(heavyPays, ["values.total >= 0"], [wrong])).result.status, "POTENTIAL_CONFLICT");
});

test("a refused rule is explained, and the corrected one is used", async () => {
    const { result, prompts } = await review(heavyPays, ["values.total >= 0", RULE], [["insufficient-evidence", []], [CONFLICT, ["P1", "P2"]]]);
    assert.equal(result.status, "POTENTIAL_CONFLICT");
    assert.match(prompts.find(prompt => /last round/.test(prompt)), /- rule values\.total >= 0: Rule not usable: the rule stays true/);
});
