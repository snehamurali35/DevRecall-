import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DecisionBuilder, DecisionStore, DependencyIndex, changedLines, checkedQuestions, eligibleDecision, planSemanticReviews, reviewChecks } from "../dist/api.js";
import { conditionCheck, effectOf, eventOf, judge, projectOf, valueCheck } from "../dist/discovery/CodeChecks.js";
import { rate, unfinished } from "../eval/questions.mjs";

const ROOT = "/project", NEW = "something the project does not do yet";
/** Facts as the analyzer gives them, as far as they are needed here. */
function source(name, code) {
    const methods = [...code.matchAll(/^    (?:@\w+\n    )?public [\w<>]+ (\w+)\(([^)]*)\)[^{]*\{\n([^]*?)^    \}/gm)].map(match => ({ symbol: `demo.${name}#${match[1]}()`, className: `demo.${name}`, methodName: match[1], lineNumber: code.slice(0, match.index).split("\n").length, annotations: [], unresolvedAnnotations: [], calls: [...match[3].matchAll(/([\w.]+)\(/g)].map(hit => hit[1]), hasBody: true, bodyFingerprint: match[3] }));
    return { filePath: `${ROOT}/${name}.java`, code, methods, methodLinks: methods.map(method => ({ symbol: method.symbol, ownerType: `demo.${name}`, methodName: method.methodName, arity: 0, varargs: false, calls: [] })) };
}
const type = (name, body) => `public class ${name} {\n${body}\n}\n`;
const JOB = type("PayoutJob", `    private static final int MAX_ATTEMPTS = 3;
    public void pay(Payout payout) {
        try {
            bank.transfer(payout.getAccount());
            payout.setStatus("PAID");
        } catch (BankException e) {
            payout.setAttempts(payout.getAttempts() + 1);
            if (payout.getAttempts() >= MAX_ATTEMPTS) {
                payout.setStatus("FAILED");
            }
        }
        payouts.save(payout);
    }`);
const LIST = type("PayoutList", `    public void show(Payout payout) {
        screen.print(payout.getAccount());
    }`);
const handler = body => type("FailedPayouts", `    public void night() {
        for (Payout payout : payouts.findByStatus("FAILED")) {
            ${body}
        }
    }`);
const indexOf = files => new DependencyIndex(ROOT, Object.entries(files).map(([name, code]) => source(name, code)));
const outputOf = (index, name, decisions = []) => ({ analysis: { detections: [], deploymentContext: null, sourceFacts: index.source(name + ".java") }, memory: { schemaVersion: 1, decisions }, verificationResults: [] });

const READ = { facts: [{ line: "PayoutJob.2", rule: "A payout is tried at most 3 times." }, { line: "PayoutJob.6", rule: "A payout that worked is \"PAID\"." }, { line: "PayoutJob.10", rule: "A payout is tried 7 times" }],
    consequences: [{ line: "PayoutJob.8", ending: "fails", situation: "The bank refuses once, and the count goes to 1.", who: "The person who waits for the money", next: "The person never gets the money", handledAt: "nobody", searchFor: "FAILED" }], mismatches: [], choices: [{ line: "PayoutJob.2", choice: "Three attempts" }] };
const OPEN = { question: "The bank has refused a payout for the last time. The person never gets the money. How does it go on?", answers: [{ label: "The payout is tried again later", action: "pay", must: "happen" }, { label: "The person is told that the money could not be sent", action: NEW, must: "happen" }, { label: "No money is sent for it again", action: "transfer", must: "never happen" }] };
const WHY = { question: "A payout is tried three times. Why this often?", moreIsHarmful: { reason: "The bank charges the shop for every single try", seenAt: "PayoutJob.5" }, lessIsHarmful: { reason: "Sellers lose their money after a short outage", seenAt: "PayoutJob.5" } };
/** A model with prepared replies. `replies` may be functions of the prompt. */
function model(replies = {}) {
    const prompts = [], next = (key, fallback, prompt) => { const list = replies[key]; const given = Array.isArray(list) ? list.length > 1 ? list.shift() : list[0] : list ?? fallback; return structuredClone(typeof given === "function" ? given(prompt) : given); };
    let last;
    return { prompts, generate: async (prompt, schema) => {
        prompts.push(prompt);
        const has = key => key in schema.properties;
        if (has("consequences")) return next("read", READ, prompt);
        if (has("moment")) return next("back", () => ({ moment: "same", ...Object.fromEntries(last.answers.map((item, i) => ["A" + (i + 1), item.action])) }), prompt);
        if (has("A")) return next("harm", { A: "less", B: "more" }, prompt);
        if (has("doneBy")) return next("done", { doneBy: "none" }, prompt);
        if (has("moreIsHarmful")) return next("why", WHY, prompt);
        return last = next("open", OPEN, prompt);
    } };
}
const ask = async (replies, files = { PayoutJob: JOB, PayoutList: LIST }, options = {}) => { const provider = model(replies), index = indexOf(files); return { provider, index, ...await checkedQuestions(provider, index, outputOf(index, "PayoutJob", options.decisions), ROOT, "", options) }; };
/** The answer as it is saved. */
function decide(index, question, label) {
    const option = question.question.options.find(item => item.label === label || item.label.endsWith("or else: " + label));
    return new DecisionBuilder().build(question, { ...option, condition: null, intentConfirmed: true }, ROOT, { detections: [], deploymentContext: null, sourceFacts: index.source("PayoutJob.java") });
}
async function save(decision, files, name, provider = model()) {
    const index = indexOf(files), output = outputOf(index, name, [decision]), plan = planSemanticReviews(output, ROOT, `${ROOT}/${name}.java`);
    const outcome = await reviewChecks(plan, [decision], index, ROOT, `${ROOT}/${name}.java`, provider);
    return { ...outcome, plan, provider, decision: outcome.update?.([decision])[0] ?? decision, result: [...outcome.broken.values()][0] };
}

test("asks what is left open and why, and records the clear rules without a question", async () => {
    const { questions, facts } = await ask();
    assert.deepEqual(questions.map(q => q.detection.evidence.kind), ["open", "reason"]);
    assert.equal(questions[0].question.options.length, 3);
    assert.ok(questions.every(q => q.question.options.every(option => option.check.checks.length && option.check.evidence.every(item => item.file && item.code))));
    assert.deepEqual(facts.map(fact => [fact.requirement, fact.status]), [["A payout is tried at most 3 times", "observed"], ['A payout that worked is "PAID"', "observed"]], "a number that is not in the code was made up");
    assert.ok(facts.every(fact => !eligibleDecision(fact)));
    assert.equal(questions[0].detection.symbol, "demo.PayoutJob#pay()");
    assert.equal(questions[1].detection.symbol, "demo.PayoutJob#pay()", "a constant belongs to the method that uses it");
});

test("the question and its check are about the same moment", async () => {
    const { provider, questions } = await ask({ back: [{ moment: "earlier", A1: "pay", A2: NEW, A3: "transfer" }, { moment: "same", A1: "pay", A2: NEW, A3: "transfer" }] });
    const wording = provider.prompts.filter(prompt => prompt.includes("The moment, exactly"));
    assert.equal(wording.length, 2);
    assert.doesNotMatch(wording[0], /the count goes to 1/, "what the model told about the first failure is dropped once the state shows the last one");
    assert.match(wording[0], /"FAILED" is set in PayoutJob\.pay[^\n]*payout\.getAttempts\(\) >= MAX_ATTEMPTS/);
    assert.match(wording[1], /tells of another moment/);
    assert.equal(questions[0].question.options.length, 3);
    assert.deepEqual((await ask({ back: { moment: "earlier", A1: "pay", A2: NEW, A3: "transfer" } })).questions.map(q => q.detection.evidence.kind), ["reason"], "never asked about the wrong moment");
});

test("an answer that says something else than its check is left out", async () => {
    const wrong = { ...OPEN, answers: [{ label: "The payout is moved to a different state", action: "pay", must: "happen" }, ...OPEN.answers.slice(1)] };
    const checks = ({ questions }) => questions[0].question.options.map(option => option.check.checks[0].action ?? option.check.checks[0].wanted);
    assert.deepEqual(checks(await ask({ open: wrong })), ["The payout is moved to a different state", OPEN.answers[1].label, "transfer"], "later code is searched for the words, not for a call that does something else");
    assert.equal(checks(await ask({ back: { moment: "same", A1: "print", A2: NEW, A3: "transfer" } }))[0], OPEN.answers[0].label);
    assert.deepEqual(checks(await ask({ back: { moment: "same", A1: "pay", A2: NEW, A3: "print" } })), ["pay", OPEN.answers[1].label], "something forbidden needs the right call");
    const allowed = { ...OPEN, answers: [OPEN.answers[0], { label: "The seller may ask for the money once more", action: "transfer", must: "never happen" }] };
    assert.ok(!(await ask({ open: allowed })).questions.some(({ question }) => question.options.some(option => /may ask/.test(option.label))), "what somebody may do is not something to look for at this moment");
    assert.equal((await ask({ back: { moment: "same", A1: "transfer", A2: NEW, A3: "transfer" } })).questions[0].question.options.length, 3, "pay calls transfer");
});

test("a reason has to follow from the change it forbids", async () => {
    const { questions, provider } = await ask({ harm: { A: "less", B: "less" } });
    assert.deepEqual(questions.map(q => q.detection.evidence.kind), ["open"]);
    assert.ok(provider.prompts.some(prompt => /does not come from this change: the value is higher than 3, so that payout\.setStatus\("FAILED"\) happens in fewer cases/.test(prompt)));
    assert.deepEqual((await ask({ why: { ...WHY, moreIsHarmful: { reason: "This leads to data inconsistency and confusion", seenAt: "PayoutJob.5" } } })).questions.map(q => q.detection.evidence.kind), ["open"]);
});

test("a loose ending is worded again, but does not cost the question", async () => {
    const { questions, provider } = await ask({ open: { ...OPEN, question: "The bank has refused a payout for the last time. What happens next?" } });
    assert.equal(provider.prompts.filter(prompt => prompt.includes("The moment, exactly")).length, 3);
    assert.equal(questions[0].question.question, "The bank has refused a payout for the last time. What happens next?");
});

test("nothing is asked again once it is decided, and only about what is new", async () => {
    const { index, questions } = await ask(), decisions = questions.map(question => decide(index, question, question.question.options[0].label));
    assert.deepEqual((await ask({}, undefined, { decisions })).questions, []);
    const before = source("PayoutJob", JOB.replace("                payout.setStatus(\"FAILED\");", "                payouts.stop(payout);")), later = await ask({ read: { ...READ, choices: [] } }, undefined, { before });
    assert.match(later.provider.prompts[0], /New or changed in this save: PayoutJob\.10\./);
    const open = JOB.replace("            if (payout.getAttempts() >= MAX_ATTEMPTS) {\n                payout.setStatus(\"FAILED\");\n            }", "            payout.setStatus(\"FAILED\");");
    assert.ok(changedLines("PayoutJob", projectOf([{ name: "PayoutJob", code: open }]), JOB).length > 0, "a condition that was taken out is a change too");
    assert.deepEqual(changedLines("PayoutJob", projectOf([{ name: "PayoutJob", code: JOB }]), JOB), []);
});

test("something new is wanted: any handling does not do, and what does it is what counts from then on", async () => {
    const { index, questions } = await ask(), wanted = decide(index, questions[0], "The person is told that the money could not be sent"), files = { PayoutJob: JOB, PayoutList: LIST };
    assert.equal(wanted.check.held, false);
    assert.equal(wanted.contract.baseline.assessment, "violated", "saved as not in the code yet");
    const quiet = await save(wanted, files, "PayoutJob");
    assert.equal(quiet.result, undefined, "no warning for what was never there");
    const retry = await save(wanted, { ...files, FailedPayouts: handler("job.pay(payout);") }, "FailedPayouts");
    assert.equal(retry.result, undefined);
    assert.equal(retry.decision.check.held, false, "a retry tells nobody");
    const again = await save(retry.decision, { ...files, FailedPayouts: handler("job.pay(payout);") }, "FailedPayouts");
    assert.equal(again.provider.prompts.length, 0, "looked at once is enough");
    const told = await save(retry.decision, { ...files, FailedPayouts: handler("mail.tellOwner(payout);") }, "FailedPayouts", model({ done: { doneBy: "tellOwner" } }));
    assert.equal(told.decision.check.checks[0].action, "tellOwner");
    assert.equal(told.decision.check.held, true);
    const gone = await save(told.decision, { ...files, FailedPayouts: handler("job.pay(payout);") }, "FailedPayouts");
    assert.match(gone.result.headline, /nothing calls tellOwner after "FAILED" is set/);
    assert.equal(gone.result.readFromCode, true);
    assert.equal(gone.provider.prompts.length, 0, "the model is not asked for what the code shows");
    assert.equal(gone.plan.jobs[0].relatedContext.changedFile, "FailedPayouts.java", "the warning is shown in the file that was changed");
});

test("a reason warns in its own direction only", async () => {
    const { index, questions } = await ask(), files = { PayoutJob: JOB.replace("= 3;", "= 5;"), PayoutList: LIST }, fewer = { PayoutJob: JOB.replace("= 3;", "= 2;"), PayoutList: LIST };
    const [more, less, both] = questions[1].question.options.map(option => decide(index, questions[1], option.label));
    assert.match(more.requirement, /^Never higher than 3 .*Reason: The bank charges/);
    assert.equal((await save(more, files, "PayoutJob")).result.status, "POTENTIAL_CONFLICT");
    const fine = await save(more, fewer, "PayoutJob");
    assert.equal(fine.result, undefined);
    assert.deepEqual([fine.plan.jobs.length, fine.settled.has(more.id)], [0, true], "what holds is not reviewed by the model");
    assert.ok((await save(less, fewer, "PayoutJob")).result);
    assert.ok((await save(both, files, "PayoutJob")).result);
});

test("what the code does not show goes to the review by the model", async () => {
    const { index, questions } = await ask(), never = decide(index, questions[0], "No money is sent for it again"), files = { PayoutJob: JOB + " ", PayoutList: LIST, FailedPayouts: type("FailedPayouts", `    public void night(Payout payout) {
        if (payout.getStatus() != "FAILED") {
            bank.transfer(payout);
        }
    }`) };
    const { result, plan, notes } = await save(never, files, "FailedPayouts");
    assert.equal(result, undefined);
    assert.ok(plan.jobs.length || notes.length, "it is not passed over");
    assert.match(notes[0], /does not show whether it still holds/);
    const own = await save(never, { ...files, PayoutJob: JOB.replace("payouts.save(payout);", "payouts.saveNow(payout);") }, "PayoutJob");
    assert.deepEqual([own.plan.jobs.length, own.notes.length], [1, 0]);
});

test("a rule nobody confirmed leads to a note, once", async () => {
    const { facts } = await ask(), changed = await save(facts[0], { PayoutJob: JOB.replace("= 3;", "= 5;") }, "PayoutJob");
    assert.equal(changed.result, undefined);
    assert.match(changed.notes[0], /nobody confirmed, has changed: "A payout is tried at most 3 times"/);
    assert.equal(changed.decision.status, "superseded");
    assert.deepEqual((await save(changed.decision, { PayoutJob: JOB.replace("= 3;", "= 5;") }, "PayoutJob")).notes, []);
    assert.deepEqual((await save(facts[0], { PayoutJob: JOB }, "PayoutJob")).notes, []);
    const { index, questions } = await ask(), decision = decide(index, questions[1], "The bank charges the shop for every single try"), later = indexOf({ PayoutJob: JOB.replace("= 3;", "= 5;") }), decisions = [facts[0], decision];
    const both = await reviewChecks(planSemanticReviews(outputOf(later, "PayoutJob", decisions), ROOT, `${ROOT}/PayoutJob.java`), decisions, later, ROOT, `${ROOT}/PayoutJob.java`);
    assert.deepEqual([both.broken.size, both.notes.length], [1, 0], "a decision about the same code says it already");
});

test("a condition that only refuses somebody is about everybody else", () => {
    const flow = guard => projectOf([{ name: "Flow", code: type("Flow", `    public void reopen(Contract contract) {\n${guard}        contract.setState("DRAFT");\n    }`) }]), refusal = rule => `        if (${rule}) {\n            throw new IllegalStateException("archived");\n        }\n`;
    const today = flow(refusal('"ARCHIVED".equals(contract.getState())')), more = conditionCheck("Flow.3", today, "more"), fewer = conditionCheck("Flow.3", today, "fewer");
    assert.equal(judge([more], flow(""), true).result, "broken", "without the refusal more contracts are reopened");
    assert.equal(judge([fewer], flow(""), true).result, "holds");
    assert.equal(judge([fewer], flow(refusal('"ARCHIVED".equals(contract.getState()) || contract.isSigned()')), true).result, "broken");
    const tries = (limit, rule = "count >= MAX") => projectOf([{ name: "Flow", code: type("Flow", `    private int MAX = ${limit};\n    public void end(int count) {\n        if (${rule}) {\n            stop();\n        }\n    }`) }]), stop = conditionCheck("Flow.4", tries(3), "fewer");
    assert.deepEqual([3, 5, 2].map(limit => judge([stop], tries(limit), true).result), ["holds", "broken", "holds"], "the condition reads the same, but the limit behind the name was moved");
    assert.match(judge([stop], tries(5), true).why, /fewer cases than before, now only if count >= 5/);
    assert.equal(judge([conditionCheck("Flow.4", tries(3, "!(count < MAX)"), "fewer")], tries(5, "!(count < MAX)"), true).result, "broken");
    const limit = projectOf([{ name: "A", code: type("A", "    private int max = 3;") }]);
    assert.equal(judge([valueCheck("A.2", "3", true, limit)], projectOf([{ name: "A", code: type("A", "    private int max = 4;") }]), true).result, "broken");
});

test("what a higher limit means is read from the code", () => {
    const desk = (rule, end = "return false;") => projectOf([{ name: "Desk", code: type("Desk", `    private static final int DAYS = 30;\n    public boolean refill(int since) {\n        if (${rule}) {\n            ${end}\n        }\n        shop.handOut(since);\n    }`) }]), of = (...args) => effectOf("Desk.2", desk(...args));
    assert.deepEqual(of("since < DAYS - 5"), { statement: "shop.handOut(since)", higher: "fewer" }, "a longer wait means fewer packs");
    assert.deepEqual(of("since >= DAYS"), { statement: "shop.handOut(since)", higher: "more" });
    assert.deepEqual(of("since >= DAYS", "shop.warn();"), { statement: "shop.warn()", higher: "fewer" });
    assert.deepEqual(effectOf("Desk.2", projectOf([{ name: "Desk", code: type("Desk", `    private static final int DAYS = 30;\n    public boolean refill(int since) {\n        if (since < DAYS - 5) {\n            return false;\n        }\n        if (left == 0) {\n            return false;\n        }\n        shop.handOut(since);\n        return true;\n    }`) }])), { statement: "shop.handOut(since)", higher: "fewer" }, "not the next condition, but what is done");
    assert.equal(of("!(since >= DAYS)"), undefined, "nothing is claimed when it is not plain");
    const page = projectOf([{ name: "Page", code: type("Page", `    public Integer salary(String viewer) {\n        if (viewer.equals(boss)) {\n            return employee.getSalary();\n        }\n        return null;\n    }`) }]);
    assert.equal(conditionCheck("Page.3", page, "more").statement, "return employee.getSalary();", "giving the salary is no refusal");
});

test("a rule and a question that describe the code wrongly are not used", async () => {
    const flow = JOB.replace("            bank.transfer", "            if (\"ARCHIVED\".equals(payout.getStatus())) {\n                throw new BankException();\n            }\n            bank.transfer"), read = rule => ({ ...READ, facts: [{ line: "PayoutJob.5", rule }] });
    const facts = async rule => (await ask({ read: read(rule) }, { PayoutJob: flow })).facts.length;
    assert.equal(await facts("A payout is only sent if it is 'ARCHIVED'"), 0);
    assert.equal(await facts("A payout is only sent if it is not 'ARCHIVED'"), 1);
    const { questions } = await ask({ harm: { A: "less", B: "more", asks: "other" } });
    assert.equal(questions[1].question.question, "A payout is tried at most 3 times. Why is it done this way?");
    assert.ok(!(await ask({ harm: { A: "less", B: "more", asks: "other", told: "other" } })).questions.some(item => item.detection.evidence.kind === "reason"), "neither the question nor the rule fits");
    assert.match(questions[1].question.options[0].label, /^Never more than 3, or else: The bank charges/);
});

test("good words are kept when only a part of them is general or a code name", async () => {
    const why = { ...WHY, moreIsHarmful: { reason: "Sellers see money that never arrives, leading to confusion and lost sales", seenAt: "PayoutJob.5" } }, open = { ...OPEN, question: "The payout is marked 'DOCTOR_NEEDED' by the PayoutJob after a BankException. How does the seller get the money?" };
    const { questions } = await ask({ why, open });
    assert.equal(questions[1].question.options[0].label, "Never more than 3, or else: Sellers see money that never arrives");
    assert.equal(questions[0].question.question, "The payout is marked doctor needed by the payout job after an error. How does the seller get the money?");
    const two = { ...OPEN, answers: [{ label: "The money goes back to the shop", action: NEW, must: "happen" }, { label: "The seller is told about the problem", action: NEW, must: "happen" }] };
    assert.equal((await ask({ open: two })).questions[0].question.options.length, 2, "two new things are told apart by their words");
});

test("a step without a state is a moment too: what fails, and what is never taken back", () => {
    const files = back => projectOf([{ name: "Count", code: type("Count", `    public void apply(Item item) {\n        item.setOnline(false);\n        page.hide(item);\n    }${back}`) }]), today = files(""), off = eventOf("Count.3", today).event, fails = eventOf("Count.4", today, true).event;
    assert.deepEqual(judge([{ kind: "after", event: off, must: "happens", action: "show" }], today, false).result, "not built yet");
    const later = files(`\n    public void refill(Item item) {\n        item.setOnline(true);\n        page.show(item);\n    }`);
    assert.equal(judge([{ kind: "after", event: off, must: "happens", action: "show" }], later, false).result, "holds");
    const caught = projectOf([{ name: "Count", code: type("Count", `    public void apply(Item item) {\n        item.setOnline(false);\n        try {\n            page.hide(item);\n        } catch (PageException e) {\n            inbox.add(item);\n        }\n    }`) }]);
    assert.equal(judge([{ kind: "after", event: fails, must: "happens", action: "add" }], today, false).result, "not built yet");
    assert.equal(judge([{ kind: "after", event: fails, must: "happens", action: "add" }], caught, false).result, "holds");
    const list = projectOf([{ name: "Rules", code: type("Rules", "    public List<String> of(Report report) {\n        awards.add(report);\n        return store.read(awards);\n    }") }]);
    assert.equal(eventOf("Rules.3", list, true), undefined, "adding to a list does not fail");
    assert.match(eventOf("Rules.4", list, true).says, /store\.read\(awards\) fails in Rules\.of/);
});

test("files of the same name are told apart, and tests take care of nothing", async () => {
    const files = { "a/PayoutJob": JOB, "b/PayoutJob": type("PayoutJob", "    public void other() {\n        a.b();\n    }"), "src/test/FailedTest": handler("job.pay(payout);").replace("FailedPayouts", "FailedTest") };
    const index = new DependencyIndex(ROOT, Object.entries(files).map(([name, code]) => ({ ...source(name.split("/").pop(), code), filePath: `${ROOT}/${name}.java` })));
    const read = JSON.parse(JSON.stringify(READ).replaceAll("PayoutJob.", "a/PayoutJob."));
    const { questions } = await checkedQuestions(model({ read }), index, { ...outputOf(index, "a/PayoutJob") }, ROOT, "", {});
    const option = questions[0].question.options[0];
    assert.deepEqual([option.check.evidence[0].file, option.check.today], ["a/PayoutJob.java", "not built yet"]);
});

test("recorded rules are stored next to decisions, and an interrupted review goes on where it stopped", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "devrecall-")), quiet = () => {};
    try {
        const { facts, questions } = await ask(), store = new DecisionStore(folder);
        await store.update(stored => [...stored, ...facts]);
        assert.deepEqual((await store.load()).decisions.map(d => d.check.held), [true, true]);
        const file = path.join(folder, "questions-2.json"), write = rows => writeFile(file, JSON.stringify({ review: 4, rows }));
        await writeFile(path.join(folder, "questions-1.json"), JSON.stringify({ rows: [] }));
        await write([{ id: "a", found: [] }, { id: "b", found: [], error: "timeout" }]);
        assert.deepEqual((await unfinished(folder, ["a", "b", "c"])).rows.map(row => row.id), ["a"], "what failed is tried again");
        await write([{ id: "a", found: [] }, { id: "b", found: questions.slice(0, 1) }]);
        assert.equal(await unfinished(folder, ["a", "b"]), undefined);
        const replies = ["n", "y", "y", "n", "the first one"];
        await rate(file, async () => replies.shift(), quiet);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")).rows[1].found[0].rating, { valid: true, obvious: false, answers: true, checks: false, checksNote: "the first one" });
    } finally { await rm(folder, { recursive: true, force: true }); }
});
