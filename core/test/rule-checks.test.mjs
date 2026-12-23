import test from "node:test";
import assert from "node:assert/strict";
import { checkRule, compareVersions, conditionsOf, limitsIn, normalizeCode, normalizeRule, rulePreviews, runGrounded } from "../dist/semantic/AnalysisSandbox.js";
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

test("real run: 'and' between a case and its result means 'if', and an extra condition cannot hide a break", async () => {
    // qwen's own rules for these two cases. DevRecall refused all of them, or accepted one that looked away from heavy orders.
    const pays = fee(free, heavyPays), fine = fee(free, smallHeavyPays);
    assert.equal((await checkRule("values.total === 50 && result.returned === 0", pays)).kind, "broken");
    assert.equal((await checkRule("values.total === 50 && values.weight > 20 && result.returned === 0", pays)).kind, "broken");
    const narrow = "values.total >= 50 && values.weight <= 20 ? result.returned === 0 : true";
    const found = await checkRule(narrow, pays);
    assert.equal(found.kind, "broken");
    assert.equal(found.rule, "!(values.total >= 50) || (result.returned === 0)");
    assert.equal((await checkRule("values.total < 50 || values.weight > 20 || result.returned === 0", pays)).kind, "broken");
    // When the requirement names the condition, it belongs there.
    assert.equal((await checkRule(narrow, { ...pays, requirement: "Orders of 50 or more with a weight of at most 20 are free." })).kind, "holds");
    assert.equal((await checkRule(narrow, fine)).kind, "holds");
    assert.match((await checkRule("values.total < 50 && result.returned === 0", pays)).why, /false for the recorded version too/);
    assert.deepEqual(conditionsOf('values["a && b"] === 1 && result.calls.some(c => c === "x")'), { conditions: ['values["a && b"] === 1'], demand: 'result.calls.some(c => c === "x")' });
    assert.equal(conditionsOf("result.returned + other.returned === values.price"), undefined);
});

test("limits are read from the requirement in both directions", () => {
    assert.deepEqual(limitsIn("applies must return true for every customer aged 65 or older"), [{ op: ">=", n: 65 }]);
    assert.deepEqual(limitsIn("Children of 12 or younger travel free."), [{ op: "<=", n: 12 }]);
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

// ---- Rules as qwen really wrote them -----------------------------------------------------------
const get = (target, name) => invoke(target, name);
const text = value => ["StringLiteralExpr: \"" + value + "\""];
const fail = type => node("ThrowStmt", node("ObjectCreationExpr", node("ClassOrInterfaceType", ["SimpleName: " + type])));

test("real run: constants, thrown types and call names are understood in a rule", async () => {
    const age = sign => block(give(op(sign, get("customer", "getAge"), name("MINIMUM_AGE"))));
    const data = project("demo.Senior#applies(Customer)", ["customer"], age(">="), age(">"), [], "The discount starts at the minimum age.");
    data.before.constants = data.after.constants = { MINIMUM_AGE: "65" };
    assert.equal((await checkRule("values['customer.getAge()'] === MINIMUM_AGE && result.returned === true", data)).kind, "broken");
    assert.match((await checkRule("values['customer.getAge()'] === LOWEST_AGE && result.returned === true", data)).why, /LOWEST_AGE is not a known constant\. Constants that are: MINIMUM_AGE/);

    const guarded = kept => block(...(kept ? [when(op("==", get("order", "getOwner"), ["NullLiteralExpr"]), fail("NoOwnerException"))] : []), act("bank", "transfer", name("order")));
    const orders = project("demo.Pay#pay(Order)", ["order"], guarded(true), guarded(false), [], "An order without an owner is refused.");
    assert.equal((await checkRule("order.getOwner() === null ? result.threw instanceof NoOwnerException : true", orders)).kind, "broken");
    assert.equal((await checkRule("order.getOwner() !== null || !result.calls.includes('bank.transfer')", orders)).kind, "broken");
});

test("a limit the change moved means the recorded limit", async () => {
    const cap = block(when(op(">", name("n"), name("MAX")), fail("TooMany")), give(name("n")));
    const data = project("demo.Page#size(int)", ["n"], cap, cap, [], "A page never holds more than the maximum.");
    data.before.constants = { MAX: "100" }; data.after.constants = { MAX: "1000" };
    assert.equal((await checkRule("values.n > MAX ? result.threw !== null : true", data)).kind, "broken");
});

test("real run: two people are compared, and a rule about the other case clears nothing", async () => {
    const same = node("MethodCallExpr", get("user", "getId"), ["SimpleName: equals"], get("payment", "getRequester"));
    const release = kept => block(...(kept ? [when(same, fail("SecurityException"))] : []), act("bank", "transfer", name("payment")));
    const data = project("demo.Pay#release(Payment, User)", ["payment", "user"], release(true), release(false), [], "Nobody may approve a payment they requested themselves.");
    const found = await checkRule("user.getId() === payment.getRequester() ? result.threw === 'SecurityException' : true", data);
    assert.equal(found.kind, "broken");
    assert.match(found.example.inputs, /user\.getId\(\) = "(\w+)", payment\.getRequester\(\) = "\1"|payment\.getRequester\(\) = "(\w+)", user\.getId\(\) = "\2"/);
    // True, but it looks away from exactly the case that changed.
    assert.match((await checkRule("user.getId() !== payment.getRequester() ? result.calls.includes('bank.transfer(payment)') : true", data)).why, /leaves out the cases the change is about.*SecurityException/);
    assert.match((await checkRule("result.calls.length < 5", data)).why, /tests nothing|does not look at what changed/);
});

test("the order of calls: a first step that no longer happens is not 'before'", async () => {
    const steps = (...calls) => block(...calls.map(c => act(c, "run", name("cart"))));
    const rule = "result.calls.indexOf('stock.run') < result.calls.indexOf('bank.run(cart)')";
    for (const after of [steps("bank", "stock"), steps("bank")])
        assert.equal((await checkRule(rule, project("demo.Shop#buy(Cart)", ["cart"], steps("stock", "bank"), after))).kind, "broken");
});

test("a rule cannot excuse the change with a value only the new code uses", async () => {
    const set = value => block(act("mail", "setChannel", node("FieldAccessExpr", name("Channel"), ["SimpleName: " + value])), act("log", "write", name("mail")));
    const outcome = await checkRule("result.state['mail.getChannel()'] === 'Channel.POST' || result.state['mail.getChannel()'] === 'Channel.EMAIL'",
        project("demo.Send#send(Mail)", ["mail"], set("EMAIL"), set("POST"), [], "Every purchase gets a receipt."));
    assert.match(outcome.why ?? "", /Channel\.POST, which only the changed code uses/);
});

test("functions: constants can be searched as a list, and a field a node does not have is an error, not a wrong finding", async () => {
    const data = fee(free, heavyPays);
    data.after.constants = { LIMIT: "50" };
    const run = body => runGrounded(`function analyze(data, params) { return {answer: "x", findings: ${body}}; }`, data, {});
    assert.deepEqual((await run('[data.after.constants.find(c => c.name === "LIMIT").value]')).result.findings, ["50"]);
    assert.equal((await run('data.after.tree.some(n => n.type === "IfStmt") ? ["has if"] : []')).kind, "found");
    assert.match((await run('data.after.tree.some(n => n.name === "Math.min") ? ["uses min"] : ["does not use min"]')).error, /a tree node has no name.*Use calls/);
    assert.match((await run("[String(values.total)]")).error, /exist only in a rule/);
});

test("a correction is a small prompt about the code that failed", async () => {
    const { prompts } = await review(heavyPays, ["values.total >= 0", RULE], [["insufficient-evidence", []], [CONFLICT, ["P1", "P2"]]]);
    const first = prompts.find(prompt => /Decide whether the facts below are ENOUGH/.test(prompt)), correction = prompts.find(prompt => /it did not work\. Correct it/.test(prompt));
    assert.match(correction, /REQUIREMENT: /);
    assert.match(correction, /the recorded version returns \d+; the current version returns \d+/);
    assert.ok(correction.length < first.length * 0.6, `${correction.length} of ${first.length}`);
});

test("real run: a variable in a call stands for its value, a constant does not", async () => {
    const edit = (...order) => block(...order);
    const store = act("history", "store", invoke("comment", "getText")), set = act("editor", "replace", name("text"));
    const data = project("demo.Edit#edit(Comment, String)", ["comment", "text"], edit(store, set), edit(set, store), [], "The old text is kept before it is replaced.");
    assert.equal((await checkRule("result.calls.indexOf('history.store(comment.getText())') < result.calls.indexOf('editor.replace(text)')", data)).kind, "broken");
    const status = value => block(act("order", "mark", node("FieldAccessExpr", name("Status"), ["SimpleName: " + value])));
    assert.equal((await checkRule("result.calls.includes('order.mark(Status.PAID)')", project("demo.Pay#pay(Order)", ["order"], status("PAID"), status("OPEN"), [], "Orders are marked paid."))).kind, "broken");
});

test("real run: a correct rule about the order of calls holds when a call was only added", async () => {
    const steps = (...calls) => block(...calls.map(c => act(c, "run", name("account"))));
    const rule = "result.calls.indexOf('exporter.run(account)') < result.calls.indexOf('accounts.run(account)')";
    const data = after => project("demo.Closing#close(Account)", ["account"], steps("exporter", "accounts"), after, [], "An account is only deleted after its data was exported.");
    assert.equal((await checkRule(rule, data(steps("exporter", "journal", "accounts")))).kind, "holds");
    assert.equal((await checkRule(rule, data(steps("accounts", "exporter")))).kind, "broken");
});

test("a rewrite is settled only when nothing was left untried", async () => {
    const tried = async (before, after) => (await compareVersions(fee(before, after))).tried;
    const guard = (sign, limit) => block(when(op(sign, name("total"), num(limit)), give(num(0))), give(num(5)));
    assert.equal(await tried(guard(">=", 50), guard(">", 49)), true);
    // The branch that differs needs a total no example reaches.
    const hidden = value => block(when(op("==", op("*", name("total"), num(7919)), num(55433)), give(num(value))), give(num(5)));
    assert.notEqual(await tried(hidden(1), hidden(2)), true);
    // One element cannot show what a loop does with several.
    const each = (...last) => block(node("ForEachStmt", node("VariableDeclarationExpr", node("VariableDeclarator", ["SimpleName: o"])), invoke("orders", "all"), block(act("mail", "send", name("o")), ...last)));
    const loops = await compareVersions(fee(each(), each(["BreakStmt"])));
    assert.equal(loops.changed + loops.expression, 0);
    assert.equal(loops.tried, false);
});

test("real run: a variable named like a helper does not hide it", async () => {
    const outcome = await runGrounded(normalizeCode('function analyze(data, params) { const nodes = nodes(data.after.tree, "IfStmt"); return {answer: "x", findings: nodes.map(n => "nodes: " + code(n.children[0]))}; }'), fee(free, heavyPays), {});
    assert.deepEqual(outcome.result.findings, ["nodes: weight > 20", "nodes: total >= 50"]);
});
