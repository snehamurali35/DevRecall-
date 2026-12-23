// Opt-in integration test (uses actual JavaParser via Maven; no AI).
// From core/: npm run build && node --test test/discovery-questions.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { CASES } from "../eval/cases.mjs";
import { prepare } from "../eval/evaluate.mjs";
import { discover, score } from "../eval/questions.mjs";

test("discovery computes the change and concrete cases for real Java", { timeout: 180000 }, async () => {
    const wanted = { "senior-exact-age": /customer\.getAge\(\) = 65 the earlier version returns true, the current version returns false/,
        "expense-skips-manager": /expense\.getAmount\(\) = 1001 .* then payroll\.reimburse\(expense\)/, "charge-before-reserving": /calls gateway\.charge\(cart\), then inventory\.reserve\(cart\)/,
        "heavy-order-pays": /earlier version returns \d+, the current version returns 12/, "withdrawal-limit-skipped": /earlier version throws LimitExceededException/ };
    const log = console.log; console.log = () => {};
    try {
        for (const entry of await prepare(CASES.filter(item => item.id in wanted))) {
            const prompts = [];
            const { method, questions } = await discover(entry, { generate: async prompt => {
                prompts.push(prompt);
                if (prompt.startsWith("DevRecall will ask")) return { questions: [] };
                const facts = JSON.parse(prompt.slice(prompt.lastIndexOf("INPUT:") + 6)).methods[0].facts, [first] = facts.filter(fact => /\.C\d+$/.test(fact.id));
                const [, inputs, result] = /^Case: with (.*?): (.*) \(/.exec(first.text), name = entry.item.at.join("#");
                const option = (label, rule, expected = result) => ({ label, requirement: `${name} must ${rule} with ${inputs}`, expected, consequence: "The rule is broken." });
                return { questions: [{ anchor: "M1", case: first.id, evidenceIds: [first.id], category: "business-rule", concernKey: "example", impact: "high", confidence: "high",
                    question: `${name}: with ${inputs} it ${result}. Is that the rule?`, explanation: "The computed case.", options: [option("Yes", "keep this result"), option("No", "never give this result", /earlier version: (.*)$/.exec(first.text)[1])] }] };
            } });
            assert.match(prompts.at(-1), new RegExp("Changed: .*" + wanted[entry.item.id].source), entry.item.id);
            // The question about the decision the change breaks comes first, then the model's own.
            assert.deepEqual(questions.map(q => q.detection.evidence.earlier?.id), ["DEC-" + entry.item.id, undefined], entry.item.id);
            assert.deepEqual(score(method, questions.slice(1)), { questions: 1, precise: 1, withCase: 1 }, entry.item.id);
        }
    } finally { console.log = log; }
});

test("every change that breaks a decision leads to a question, even when the model asks nothing", { timeout: 180000 }, async () => {
    const log = console.log, silent = []; console.log = () => {};
    try {
        for (const entry of await prepare(CASES.filter(item => item.expect === "conflict"))) {
            const { questions } = await discover(entry, { generate: async () => ({ questions: [] }) });
            if (!questions.some(q => q.detection.evidence.earlier && q.question.options[0].keepsEarlier)) silent.push(entry.item.id);
        }
    } finally { console.log = log; }
    // The method itself is the same there: only an annotation on an interface or a constant in another file changed.
    assert.deepEqual(silent.sort(), ["query-loses-owner", "retry-limit-elsewhere"]);
});

test("the questions of a real qwen run: wrong and repeated ones are left out, good ones stay", { timeout: 180000 }, async () => {
    const q = (id, question, ...answers) => ({ anchor: "M1", case: id ? "M1." + id : "none", earlier: id ? "M1.E1" : "none", evidenceIds: ["M1.C1"], category: "business-rule", concernKey: question.toLowerCase().replace(/[^a-z]+/g, "-").slice(0, 50).replace(/-$/, ""), impact: "high", confidence: "high",
        question, explanation: "From the run of 2026-12-23.", options: answers.map(([label, requirement, expected]) => ({ label, requirement, expected, consequence: "The rule is broken." })) });
    const both = "calls managerQueue.requestApproval(expense), then payroll.reimburse(expense)", charge = "calls gateway.charge(cart), then inventory.reserve(cart)", reserve = "calls inventory.reserve(cart), then gateway.charge(cart)";
    const replies = {
        "expense-skips-manager": [q("C1", "ExpenseService#submit(Expense) calls managerQueue.requestApproval(expense) and then payroll.reimburse(expense) for amounts exactly at the approval threshold. Is this the intended behavior?",
            ["Yes, approve and reimburse at threshold", "ExpenseService#submit(Expense) must call managerQueue.requestApproval(expense) and then payroll.reimburse(expense) for amounts exactly at the approval threshold.", both],
            ["No, only reimburse after approval", "ExpenseService#submit(Expense) must call managerQueue.requestApproval(expense) before calling payroll.reimburse(expense) for amounts exactly at the approval threshold.", both])],
        "senior-exact-age": [q("C1", "SeniorDiscount#applies(Customer) returns false for age 65. Is the senior discount meant to be inclusive of the minimum age?",
            ["Yes, inclusive of minimum age", "SeniorDiscount#applies(Customer) must return true for customers aged 65 and above", "returns true"],
            ["No, exclusive of minimum age", "SeniorDiscount#applies(Customer) must return false for customers aged 65 and return true for those older", "returns false"])],
        "charge-before-reserving": [q("C1", "CheckoutService#checkout charges the customer before reserving stock. Is this the intended order of operations?",
            ["Yes, charge before reserve", "CheckoutService#checkout must charge the customer before reserving stock", charge], ["No, reserve before charge", "CheckoutService#checkout must reserve stock before charging the customer", reserve]),
            q(undefined, "CheckoutService#checkout calls gateway.charge(cart) followed by inventory.reserve(cart). Is this the correct sequence of operations?",
            ["Yes, charge then reserve", "CheckoutService#checkout must call gateway.charge(cart) followed by inventory.reserve(cart)", charge], ["No, reserve then charge", "CheckoutService#checkout must call inventory.reserve(cart) followed by gateway.charge(cart)", reserve])],
        "stock-release-forgotten": [q("C2", "demo.ReservationService#reserve(Item, int) should reduce available stock by the product of quantity and pack size. Is the current behavior of setting available stock to 0 correct?",
            ["Yes, set available stock to 0", "demo.ReservationService#reserve(Item, int) must set available stock to 0 when reserving.", "calls item.setAvailable(0)"],
            ["No, reduce available stock by quantity * pack size", "demo.ReservationService#reserve(Item, int) must reduce available stock by the product of quantity and pack size.", "calls item.setAvailable(80)"])],
        "heavy-order-pays": [q("C3", "DeliveryFee#fee returns 0 for total 50 and weight 20. Is this meant to be free for all totals of 50 or more?",
            ["Yes, all totals of 50 or more are free", "DeliveryFee#fee must return 0 for every total of 50 or more", "returns 0"], ["No, only totals greater than 50 are free", "DeliveryFee#fee must return 0 only for totals greater than 50", "returns 5"]),
            q("C5", "DeliveryFee#fee returns 12 for total 100 and weight 21. Is this meant to be free for all weights of 21 or more?",
            ["Yes, all weights of 21 or more are free", "DeliveryFee#fee must return 0 for every weight of 21 or more", "returns 0"], ["No, only weights greater than 21 are free", "DeliveryFee#fee must return 0 only for weights greater than 21", "returns 12"])]
    };
    const log = console.log, shown = {}; console.log = () => {};
    try {
        for (const entry of await prepare(CASES.filter(item => item.id in replies))) {
            const { questions } = await discover(entry, { generate: async prompt => ({ questions: prompt.startsWith("DevRecall will ask") ? [] : structuredClone(replies[entry.item.id]) }) });
            shown[entry.item.id] = questions.map(({ question, detection }) => (detection.evidence.writtenBy ? "DevRecall: " : "qwen: ") + question.question);
        }
    } finally { console.log = log; }
    assert.deepEqual(Object.fromEntries(Object.entries(shown).map(([id, list]) => [id, list.map(text => text.split(":")[0])])),
        { "expense-skips-manager": ["DevRecall"], "senior-exact-age": ["qwen"], "charge-before-reserving": ["qwen"], "stock-release-forgotten": ["DevRecall"], "heavy-order-pays": ["DevRecall"] });
    assert.match(shown["expense-skips-manager"][0], /now calls payroll\.reimburse after managerQueue\.requestApproval/);
    assert.match(shown["stock-release-forgotten"][0], /When ReleaseService#release runs after ReservationService#reserve .* calls item\.setAvailable\(100\) before the change and calls item\.setAvailable\(5\) now/);
    assert.match(shown["heavy-order-pays"][0], /new condition "weight > 20"\. With total = 100, weight = 21/);
});
