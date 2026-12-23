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
                const option = (label, rule) => ({ label, requirement: `${name} must ${rule} with ${inputs}`, expected: result, consequence: "The rule is broken." });
                return { questions: [{ anchor: "M1", case: first.id, evidenceIds: [first.id], category: "business-rule", concernKey: "example", impact: "high", confidence: "high",
                    question: `${name}: with ${inputs} it ${result}. Is that the rule?`, explanation: "The computed case.", options: [option("Yes", "keep this result"), option("No", "never give this result")] }] };
            } });
            assert.match(prompts.at(-1), new RegExp("Changed: .*" + wanted[entry.item.id].source), entry.item.id);
            assert.equal(questions.length, 1, entry.item.id);
            assert.deepEqual(score(method, questions), { questions: 1, precise: 1, withCase: 1 }, entry.item.id);
        }
    } finally { console.log = log; }
});
