// Opt-in integration test (uses actual JavaParser via Maven; no AI).
// From core/: npm run build && node --test test/discovery-questions.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { CASES } from "../eval/cases.mjs";
import { LOGIC_CASES, NEW_REVIEW_CASES, QUESTION_CASES, RAN_REVIEW_CASES, REVIEW_CASES, SEEN_CASES, SEEN_LOGIC_CASES } from "../eval/question-cases.mjs";
import { prepare } from "../eval/evaluate.mjs";
import { discover, score } from "../eval/questions.mjs";
import { DecisionBuilder, topicOf } from "../dist/api.js";

/** The words for one decision, as the model returns them. */
const words = (question, earlier, current, id = "Q1") => ({ id, purpose: "p", question, explanation: "What can go wrong.", ...Object.fromEntries(Object.entries({ earlier, current }).map(([version, [label, reason]]) => [version, { label, reason, consequence: "The rule is broken." }])) });
/** Runs discovery with fixed wording: replies[id] is one list per round. */
async function wordedRun(replies, use) {
    const log = console.log, result = {}; console.log = () => {};
    try {
        for (const entry of await prepare([...SEEN_CASES, ...CASES].filter(item => item.id in replies))) {
            const prompts = [];
            const { method, questions } = await discover(entry, { generate: async prompt => {
                if (prompt.startsWith("DevRecall will ask") || prompt.startsWith("Read this Java file")) return { questions: [] };
                prompts.push(prompt);
                return { questions: structuredClone(replies[entry.item.id][Math.min(prompts.length, replies[entry.item.id].length) - 1]) };
            } });
            result[entry.item.id] = { method, questions, prompts, by: questions.map(q => q.detection.evidence.writtenBy ?? "qwen") };
        }
    } finally { console.log = log; }
    return result;
}

test("DevRecall fixes facts and rules, the model words them", { timeout: 180000 }, async () => {
    const run = await wordedRun({
        "charge-before-reserving": [[words("CheckoutService#checkout now calls gateway.charge before inventory.reserve. Must stock be reserved before the customer is charged?",
            ["Yes, reserve first", "nobody pays for something that is sold out"], ["No, charge first", "stock is only held for paid orders"])]],
        "expense-skips-manager": [[words("ExpenseService#submit now calls payroll.reimburse after managerQueue.requestApproval. Does the money have to wait until a manager has approved it?",
            ["Yes, wait for the approval", "no large expense is paid unseen"], ["No, asking for approval is enough", "employees get their money back sooner"])]],
        "overtime-for-all-hours": [[words('WeeklyPay#pay now returns "hours * rate * 2" once hours > WEEKLY_HOURS. Which hours are paid at the overtime rate?',
            ["Only the hours above WEEKLY_HOURS", "regular hours cost the regular rate"], ["All hours of that week", "long weeks are rewarded"])]]
    });
    for (const [id, { by, questions, method }] of Object.entries(run)) {
        assert.deepEqual(by, ["qwen"], id);
        assert.deepEqual(questions[0].question.options.map(option => option.version).sort(), ["current", "earlier"], id);
        assert.equal(score(method, questions).withCase, 1, id);
    }
    const saved = id => run[id].questions[0].question.options.map(option => option.requirement);
    assert.deepEqual(saved("charge-before-reserving"), ["Stock is reserved before the customer is charged.", "CheckoutService#checkout must call gateway.charge before inventory.reserve. Reason: Stock is only held for paid orders."]);
    assert.match(saved("expense-skips-manager")[1], /^ExpenseService#submit must call payroll\.reimburse after managerQueue\.requestApproval; with expense\.getAmount\(\) = 1001 it calls .*\. Reason: Employees get their money back sooner\.$/);
    // Nothing was decided before, so both answers are new rules.
    assert.ok(saved("overtime-for-all-hours").some(rule => /must return "WEEKLY_HOURS \* rate \+ .*"; with hours = \d+, rate = \d+ it returns \d+\. Reason: Regular hours cost the regular rate\.$/.test(rule)));
});

test("every change that breaks a decision leads to a question, even when the model asks nothing", { timeout: 180000 }, async () => {
    const log = console.log, silent = []; console.log = () => {};
    try {
        for (const entry of await prepare([...QUESTION_CASES, ...SEEN_CASES, ...CASES].filter(item => item.expect === "conflict" && !item.undecided))) {
            const { questions } = await discover(entry, { generate: async () => ({ questions: [] }) });
            if (!questions.some(q => q.detection.evidence.earlier && q.question.options[0].keepsEarlier)) silent.push(entry.item.id);
        }
    } finally { console.log = log; }
    // The method itself is the same there: only an annotation on an interface or a constant in another file changed.
    assert.deepEqual(silent.sort(), ["query-loses-owner", "retry-limit-elsewhere"]);
});

test("wording of a real qwen run that is wrong about the current code is refused", { timeout: 180000 }, async () => {
    const heavy = words("DeliveryFee#fee returns 0 for orders of 50 or more. Must orders of 50 or more be delivered free?", ["Yes, orders of 50 or more are free", "customers know their orders are free"], ["No, weight > 20 always costs", "heavy parcels pay for themselves"]);
    const good = "DeliveryFee#fee now has the new condition \"weight > 20\". Must heavy orders of 50 or more still be delivered free?";
    const run = await wordedRun({
        // The code calls charge first now. Refused twice, so the question stays as DevRecall wrote it.
        "charge-before-reserving": [[words("CheckoutService#checkout calls inventory.reserve before gateway.charge. Must stock be reserved before the customer is charged?", ["Yes, reserve first", "a"], ["No, charge first", "b"])]],
        // Corrected in the second round, with the answers mixed up at first.
        "heavy-order-pays": [[heavy], [{ ...heavy, question: good }]],
        "senior-exact-age": [[words('SeniorDiscount#applies now returns "customer.getAge() > MINIMUM_AGE". Was this change intentional?', ["Yes", "a"], ["No", "b"])], []],
        "stock-release-forgotten": [[words("ReservationService#reserve now calls item.setAvailable with item.getPackSize(). Must ReleaseService#release put back exactly what was taken?", ["Yes, put back the same stock", "stock stays true"], ["No, packs may stay out", "opened packs are not sold again"]),
            words("ReservationService#reserve now calls item.setAvailable with quantity * item.getPackSize(). Does quantity count packs or single items?", ["Single items", "customers can order less than a pack"], ["Whole packs", "stock counts what leaves the shelf"], "Q2")]]
    });
    assert.deepEqual(Object.fromEntries(Object.entries(run).map(([id, { by }]) => [id, by])), { "charge-before-reserving": ["devrecall"], "heavy-order-pays": ["qwen"], "senior-exact-age": ["devrecall"], "stock-release-forgotten": ["qwen", "qwen"] });
    assert.match(run["charge-before-reserving"].prompts[1], /not true for the current code: the current version calls gateway\.charge before inventory\.reserve/);
    assert.match(run["heavy-order-pays"].prompts[1], /not true for the current code: with total = 100, weight = 21 the current version returns 12/);
    const [stock] = run["stock-release-forgotten"].questions;
    assert.deepEqual(stock.question.options.map(option => option.version), ["earlier", "current"]);
    assert.match(stock.question.options[1].requirement, /^When ReleaseService#release runs after ReservationService#reserve, it is not required that item\.getAvailable\(\) ends at the value it started with; with .*\. Reason: Opened packs/);
});

test("answers say what is saved: a second real run with wording by qwen", { timeout: 180000 }, async () => {
    const door = words('DoorControl#open now checks "!alarm && badge.isValid()" instead of "alarm || badge.isValid()". Does the door need to be open during an alarm without a valid badge?',
        ["Yes, open during alarm without a valid badge", "protects people"], ["No, do not open during alarm without a valid badge", "protects against unauthorized access during an alarm"]);
    const warehouse = words("OrderCancellation#cancel no longer calls warehouse.stopPacking. Does the warehouse need to stop packing the order before confirming the cancellation?",
        ["Yes, stop packing first", "to prevent packing a cancelled order"], ["No, confirm cancellation first", "to quickly inform the customer about the cancellation"]);
    const run = await wordedRun({
        "locked-door-opened": [[door], [{ ...door, current: { ...door.current, label: "No, keep the door locked during an alarm" } }]],
        "warehouse-not-told": [[warehouse], [{ ...warehouse, earlier: { ...warehouse.earlier, label: "Yes, tell the warehouse to stop packing" }, current: { ...warehouse.current, label: "No, the warehouse is not told" } }]],
        "paused-member-billed": [[words("After the change to MembershipDesk#pause, MonthlyBilling#bill calls cashier.collect. May a member who has paused be charged?", ["No, paused members are not charged", "x"], ["Yes, charge them", "The system needs to handle the state differently"]),
            words("MembershipDesk#pause now calls member.setState(MemberState.SUSPENDED). Which state does a member have who pauses?", ["Yes, PAUSED", "Members can come back"], ["No, SUSPENDED", "Staff see who is away"], "Q2")]]
    });
    for (const [id, { by }] of Object.entries(run)) assert.ok(by.every(who => who === "qwen"), id);
    const options = (id, at = 0) => run[id].questions[at].question.options;
    assert.match(run["locked-door-opened"].prompts[1], /the label of current says something else than its rule: it is limited to one value of badge\.isValid\(\)/);
    assert.match(run["warehouse-not-told"].prompts[1], /the current version does not call warehouse\.stopPacking at all/);
    assert.deepEqual(options("warehouse-not-told").map(option => [option.version, option.label, option.requirement]), [["current", "The warehouse is not told", "OrderCancellation#cancel must not call warehouse.stopPacking. Reason: To quickly inform the customer about the cancellation."],
        ["earlier", "Tell the warehouse to stop packing", "OrderCancellation#cancel must call warehouse.stopPacking. Reason: To prevent packing a cancelled order."]]);
    // What the change does to billing is asked first; an empty reason is left out.
    assert.match(options("paused-member-billed")[1].requirement, /^When MonthlyBilling#bill runs after MembershipDesk#pause, it may call cashier\.collect; with any input it calls cashier\.collect\(member\)$/);
    assert.deepEqual(options("paused-member-billed", 1).map(option => option.label), ["SUSPENDED", "PAUSED"]);
});

test("the unseen sample changes are computed; what they ask is left to a real run", { timeout: 180000 }, async () => {
    const log = console.log; console.log = () => {};
    try {
        for (const entry of await prepare(QUESTION_CASES)) {
            const { questions } = await discover(entry, { generate: async () => ({ questions: [] }) });
            assert.ok(questions.length > 0 && questions.every(q => q.detection.evidence.example), entry.item.id);
        }
    } finally { console.log = log; }
});

/** The new ones are left to a real run. */
const SEEN_REVIEW = REVIEW_CASES.filter(item => ![...RAN_REVIEW_CASES, ...NEW_REVIEW_CASES].includes(item));

/** A choice as the model names it, from the few things a test cares about. */
const choice = ({ unclear, alternatives, ...item }) => ({ kind: "rule", causedBy: "a customer", moment: unclear, today: { behavior: alternatives[0], gain: "Somebody gains from it." }, others: alternatives.slice(1).map(behavior => ({ behavior, gain: "Somebody gains from it." })), ...item });

/** A scripted run of the logic step: `plan` is what the model reads in the file, `asks` the questions in the order asked for. */
async function logicRun(item, plan, asks, functions = [], decided = []) {
    const log = console.log, prompts = { read: [], probe: [], ask: [], other: [] }, steps = [], left = []; console.log = () => {};
    try {
        const [entry] = await prepare([item]);
        const { questions } = await discover(entry, { generate: async prompt => {
            const phase = prompt.startsWith("Read this Java file") ? "read" : prompt.startsWith("DevRecall will ask") ? "probe" : prompt.startsWith("Ask the developer of a Java method") ? "ask" : "other";
            prompts[phase].push(prompt);
            if (phase === "read") return { purpose: "Keeps the records of a small business.", ...(Array.isArray(plan) ? { open: plan.map(choice) } : plan) };
            if (phase === "probe") return { questions: prompts.probe.length === 1 ? functions : [] };
            return phase === "ask" ? { evidenceIds: [prompt.match(/^(M\d+\.\w+): /m)[1]], ...structuredClone(asks[Math.min(prompts.ask.length, asks.length) - 1]) } : { questions: [] };
        } }, { onStep: step => steps.push(step), onOpen: (symbol, decisions) => left.push(...decisions.map(topicOf)), decided });
        return { questions, prompts, steps, left };
    } finally { console.log = log; }
}
const portions = { decision: "Lines are stored in portions, so a failure leaves part of the import behind", method: "SupplierImport#run", detail: "if (batch.size() == BATCH) { products.saveAll(batch); batch.clear(); }",
    unclear: "Why part of a file may stay stored", alternatives: ["Most prices are new", "The file is too large"], look: "NightJob#night" };
const whyPortions = { question: "SupplierImport#run stores every BATCH lines with products.saveAll, and NightJob#night starts it with the newest file. What has to happen with the stored portions when a later one fails?", explanation: "NightJob#night does not start the same file again.",
    answers: [{ label: "Yes, most prices should be new in the morning", rule: "SupplierImport#run must store each portion of BATCH lines with products.saveAll and keep it when a later one fails", fits: true, reason: "Customers see new prices for most products", ifBroken: "One bad line keeps all prices old." },
        { label: "A file is stored completely or not at all", rule: "SupplierImport#run must call products.saveAll once with all lines of a file", fits: false, reason: "Purchasing can trust that a file is complete.", ifBroken: "Nobody knows which prices are new." }] };
const starters = { question: "Who starts the import?", name: "starters", params: [], code: 'function analyze(data, params) { return {answer: "Who starts it", findings: data.methods.filter(m => m.calls.includes("supplierImport.run")).map(m => m.owner + "#" + m.name + " starts it")}; }' };

test("a large piece of new code is asked about by the decisions its logic rests on", { timeout: 180000 }, async () => {
    const [flow] = SEEN_LOGIC_CASES, secret = { ...flow, edits: [[flow.edits[0][0], flow.edits[0][1], flow.edits[0][2].replace("    public void run", "    private static final String PASSWORD = \"hunter2secret\";\n\n    // Purchasing asked for this.\n    public void run")]] };
    const { questions, prompts } = await logicRun(secret, [portions, { ...portions, decision: "Made up", detail: "redis.lock(file)" }], [whyPortions], [starters]);
    // The model reads the whole file with its comments, and what the project does with it. A detail that is not in the code is left out.
    assert.match(prompts.read[0], /recentWork":\["SupplierImport#run","SupplierImport#convert"\]/);
    assert.match(prompts.read[0], /NightJob#night calls SupplierImport#run/);
    assert.match(prompts.read[0], /Purchasing asked for this[\s\S]*private Product convert/);
    assert.ok(![...prompts.read, ...prompts.ask].some(prompt => prompt.includes("hunter2secret")));
    assert.equal(prompts.ask.length, 1);
    // Generated code looks into the decision, follows what it found, and the question can cite it.
    assert.match(prompts.probe[0], /Lines are stored in portions[\s\S]*could have meant: Most prices are new; or: The file is too large[\s\S]*Worth knowing: NightJob#night/);
    assert.match(prompts.ask[0], /What the file is for: Keeps the records of a small business\.[\s\S]*Behaviors to start from: Most prices are new; The file is too large/);
    // One function that found something is enough.
    assert.equal(prompts.probe.length, 1);
    assert.equal((await logicRun(secret, [{ ...portions, look: "" }], [whyPortions], [starters])).prompts.probe.length, 0);
    assert.match(prompts.ask[0], /OTHER CODE:[\s\S]*supplierImport\.run\(inbox\.newest\(\)\)/);
    assert.equal(questions.length, 1);
    assert.equal(questions[0].question.question, "This code stores every BATCH lines with save all products, and this code starts it with the newest file. What has to happen with the stored portions when a later one fails?");
    assert.ok(questions[0].detection.evidence.citations.some(text => /NightJob#night/.test(text)));
    assert.deepEqual(questions[0].question.options.map(option => option.requirement), whyPortions.answers.map(({ rule, reason }) => `${rule}. Reason: ${reason.replace(/\.$/, "")}.`));
});

test("after a change the logic is asked about, not the difference; a broken decision is still asked about", { timeout: 180000 }, async () => {
    const restore = { decision: "A deleted note stays in the database", method: "NoteService#delete", detail: "", unclear: "Why", alternatives: ["a", "b"], look: "" };
    const deleted = SEEN_LOGIC_CASES.find(item => item.id === "note-really-deleted"), line = deleted.edits[0][2].match(/\w+\.\w+\(\w*\)/)[0], call = line.split("(")[0];
    const ask = { question: `NoteService#delete removes a note with ${call}. What has to be left of the note afterwards?`, explanation: "Nothing is left of it.", answers: [
        { label: "Users expect deleted notes to be gone", rule: `NoteService#delete must remove the note with ${call}`, fits: true, reason: "Users can rely on it that nobody reads a deleted note.", ifBroken: "Private notes stay readable." },
        { label: "A note has to stay for a while", rule: `NoteService#delete must not call ${call} before the user had time to restore the note`, fits: false, reason: "Users can undo a mistake.", ifBroken: "Notes are lost." }] };
    const { questions, prompts } = await logicRun(deleted, [{ ...restore, detail: line }], [{ ...ask, question: "Was this intentional?" }, ask]);
    assert.match(prompts.ask[1], /Your last question was refused: it asks whether something is intentional/);
    assert.deepEqual(questions.map(q => Boolean(q.detection.evidence.earlier)), [true, false]);
    assert.ok(!questions.some(q => /instead of/.test(q.question.question)), "no before and after question");
    // Refused twice: the change is still asked about, so nothing is lost.
    const fallback = await logicRun({ ...deleted, undecided: true }, [{ ...restore, detail: line }], [{ ...ask, question: "Was this intentional?" }]);
    assert.equal(fallback.questions[0]?.detection.evidence.writtenBy, "devrecall");
});

test("code that did not change is asked about too, and every sample can be read", { timeout: 180000 }, async () => {
    const seats = SEEN_LOGIC_CASES.find(item => item.id === "seats-counted-twice"), { prompts } = await logicRun(seats, [], [{}]);
    assert.match(prompts.read[0], /recentWork":\[\]/);
    assert.equal(prompts.ask.length, 0);
    for (const { item, now } of await prepare([...SEEN_LOGIC_CASES, ...LOGIC_CASES])) assert.ok(now.some(entry => entry.code.includes(item.at[1]) && entry.methods.some(method => method.methodName === item.at[1])), item.id);
});

test("a decision behind the logic is linked to the properties it speaks of, and is not asked about twice", { timeout: 180000 }, async () => {
    const java = (name, body) => ({ [name + ".java"]: `package demo;\n\npublic class ${name} {\n${body}\n}\n` });
    const item = { id: "reminder-skips-cancelled", set: "questions", kind: "question", evidence: "changed method", expect: "harmless", undecided: true, at: ["ReminderJob", "remind"], requirement: "No reminder for a cancelled visit.",
        files: { ...java("Visit", "    private boolean cancelled;\n\n    public boolean isCancelled() {\n        return cancelled;\n    }\n\n    public void setCancelled(boolean cancelled) {\n        this.cancelled = cancelled;\n    }"), ...java("ReminderJob", "") },
        edits: [["ReminderJob", "public class ReminderJob {\n", "public class ReminderJob {\n    private final Mailer mailer;\n\n    public void remind(Visit visit) {\n        if (visit.isCancelled()) {\n            return;\n        }\n        mailer.send(visit);\n    }\n"]] };
    const plan = { decision: "Cancelled visits get no reminder", method: "ReminderJob#remind", detail: "if (visit.isCancelled()) {", unclear: "Why", alternatives: ["a", "b"], look: "Who cancels" };
    const answer = (label, rule, fits) => ({ label, rule, fits, reason: "Customers do not come in vain.", ifBroken: "Customers come in vain." });
    const ask = { question: "ReminderJob#remind returns before mailer.send when visit.isCancelled(). Who has to get a reminder?", explanation: "mailer.send is skipped.",
        answers: [answer("Nobody comes", "ReminderJob#remind must not call mailer.send if visit.isCancelled()", true), answer("Remind everybody", "ReminderJob#remind must call mailer.send for every visit", false)] };
    const { questions: [first] } = await logicRun(item, [plan], [ask]);
    assert.deepEqual(first.detection.evidence.dataKeys, ["demo.Visit#cancelled"]);
    const answered = { id: "DEC-1", status: "accepted", considerationId: first.question.considerationId, title: "t", reason: "r", requirement: "r", evidence: [], dependencies: [],
        source: { file: "ReminderJob.java", symbol: first.detection.symbol, fingerprint: "sha256:other", patternId: "AI_DISCOVERED_CONCERN" } };
    const { questions } = await logicRun(item, [plan], [ask], [], [answered]);
    assert.ok(!questions.some(q => q.question.question === ask.question));
});

test("rules that qwen saved in the demo are completed: both sides of a condition, the value that is set, what goes wrong", { timeout: 180000 }, async () => {
    const body = "    private static final int FREE_HOURS = 24;\n\n    public void cancel(Appointment appointment) {\n        if (appointment.isCancelled()) {\n            return;\n        }\n        appointment.setCancelled(true);\n        appointments.save(appointment);\n        if (appointment.getHoursUntilStart() >= FREE_HOURS) {\n            payments.refund(appointment);\n        }\n    }";
    const item = { ...SEEN_LOGIC_CASES[0], id: "cancellation-demo", at: ["CancellationDesk", "cancel"], edits: [], files: { "CancellationDesk.java": `package demo;\n\npublic class CancellationDesk {\n${body}\n}\n` } };
    const point = detail => ({ decision: "d", method: "CancellationDesk#cancel", detail, unclear: "u", alternatives: ["a", "b"], look: "" });
    const answer = (label, rule, fits, reason, ifBroken) => ({ label, rule: "CancellationDesk#cancel must " + rule, fits, reason, ifBroken });
    const other = answer("Customers may cancel at any time", "call payments.refund for every cancelled appointment", false, "Customers trust the practice.", "Customers lose money.");
    const refund = (rule, ifBroken) => ({ question: "CancellationDesk#cancel calls payments.refund when appointment.getHoursUntilStart() is FREE_HOURS or more. What has to happen with the money after a later cancellation?", explanation: "FREE_HOURS is 24.",
        answers: [answer("Refund from 24 hours", rule, true, "Business wants to ensure fair refund policies by issuing refunds for cancellations made 24 hours or more before the start", ifBroken), other] });
    const short = refund("issue a refund if appointment.getHoursUntilStart() is 24 or more", "Refunds are issued for cancellations made exactly 24 hours before the start."), full = refund("call payments.refund only if appointment.getHoursUntilStart() is 24 or more", "The practice pays back appointments it can no longer fill.");
    const hours = point("if (appointment.getHoursUntilStart() >= FREE_HOURS) { payments.refund(appointment); }");

    const fixed = await logicRun(item, [hours], [short, full]);
    assert.match(fixed.prompts.ask[1], /describes what happens when the rule is followed/);
    assert.match(fixed.questions[0].question.options[0].requirement, /payments\.refund only if/);
    // Not improved, or answered with something unusable: DevRecall asks in its own words, and its rule covers both sides.
    for (const second of [short, {}]) {
        const { questions: [own] } = await logicRun(item, [hours], [short, second]);
        assert.equal(own.detection.evidence.writtenBy, "devrecall");
        assert.match(own.question.options[0].requirement, /^CancellationDesk#cancel must call payments\.refund\(appointment\) only if .*appointment\.getHoursUntilStart\(\) >= FREE_HOURS/);
    }
    // With a third, complete answer the question stays, without the incomplete one.
    const half = answer("Refund from two days", "issue a refund if appointment.getHoursUntilStart() is 48 or more", false, "The practice can fill the place.", "The practice loses money.");
    assert.deepEqual((await logicRun(item, [hours], [{ ...full, answers: [...full.answers, half] }])).questions[0].question.options.map(option => option.label), full.answers.map(answer => answer.label));
    // A complete question is not sent back.
    assert.equal((await logicRun(item, [hours], [full])).prompts.ask.length, 1);

    const order = rule => ({ question: "CancellationDesk#cancel calls appointments.save before payments.refund. What has to be done first, in case one of them fails?", explanation: "Both follow each other.",
        answers: [answer("Save first", rule, true, "Accounting finds a cancellation for every refund.", "Money goes back for an appointment that nobody cancelled."), other] });
    const state = await logicRun(item, [point("appointment.setCancelled(true);\nappointments.save(appointment);")], [order("save the appointment before calling payments.refund"), order("call appointment.setCancelled(true) and appointments.save before payments.refund")]);
    assert.match(state.prompts.ask[1], /leaves out setCancelled\(true\), which belongs to this decision/);
    assert.match(state.questions[0].question.options[0].requirement, /setCancelled\(true\) and appointments\.save/);

    const twice = question => ({ question, explanation: "It returns early.", answers: [answer("Nothing happens twice", "check if the appointment is already cancelled with appointment.isCancelled() before proceeding", true, "Customers get their money once.", "Customers are refunded twice."), other] });
    const checked = await logicRun(item, [point("if (appointment.isCancelled()) { return; }")], [twice("CancellationDesk#cancel prevents re-scheduling of cancelled appointments with appointment.isCancelled(). What has to happen with a second call?"), twice("CancellationDesk#cancel returns at once when appointment.isCancelled(). What has to happen with a second call?")]);
    assert.match(checked.prompts.ask[1], /refused: the question states a purpose\. Say only what the code does[^;]*\. Correct it/);
    assert.match(checked.questions[0].question.question, /returns at once/);

    // Step 5 of the demo: the order of saving and refunding is decided already, and it is no answer to a question about setCancelled.
    const accepted = [{ id: "DEC-1", status: "accepted", considerationId: "discovery:other", title: "t", reason: "r", requirement: "CancellationDesk#cancel must save the appointment before calling payments.refund. Reason: Records are complete.", evidence: [], dependencies: [],
        source: { file: "CancellationDesk.java", symbol: "demo.CancellationDesk#cancel(Appointment)", fingerprint: "sha256:other", patternId: "AI_DISCOVERED_CONCERN" } }];
    const set = answer("Reminders read the stored value", "call appointment.setCancelled(true) before appointments.save", true, "The desk finds every cancelled appointment.", "Customers are reminded of a visit they cancelled.");
    const old = answer("Save the appointment before refunding", "save the appointment before calling payments.refund", true, "Accounting finds it.", "Money goes back twice.");
    const purpose = answers => ({ question: "CancellationDesk#cancel calls appointment.setCancelled(true) before appointments.save. What has to be stored?", explanation: "Both follow each other.", answers });
    const marked = point("appointment.setCancelled(true);"), runDecided = (...asks) => logicRun(item, [marked], asks, [], accepted);
    const better = await runDecided(purpose([old, other]), purpose([set, other]));
    assert.match(better.prompts.ask[0], /Decided already\. Do not offer these[\s\S]*save the appointment before calling payments\.refund/);
    assert.match(better.prompts.ask[1], /"Save the appointment before refunding" is decided already/);
    assert.deepEqual(better.questions[0].question.options.map(option => option.label), [set.label, other.label]);
    // Never improved: the repeated answer goes. Without another one that describes the code, there is nothing left to ask.
    assert.deepEqual((await runDecided(purpose([old, set, other]))).questions[0].question.options.map(option => option.label), [set.label, other.label]);
    assert.ok(!(await runDecided(purpose([old, other]))).questions.some(q => q.question.options.some(option => option.label === old.label)));
});

test("every answer is another behavior: the same one with another reason is sent back, then replaced by its opposite", { timeout: 180000 }, async () => {
    const item = { ...SEEN_LOGIC_CASES[0], id: "scan-stored", at: ["ScanDesk", "receive"], edits: [], files: { "ScanDesk.java": `package demo;\n\npublic class ScanDesk {\n    private final UnknownScans unknownScans;\n\n    public void receive(Scan scan, Parcel parcel) {\n        if (parcel == null) {\n            unknownScans.save(scan);\n            return;\n        }\n        parcel.setStatus(scan.getStatus());\n    }\n}\n` } };
    const plan = { kind: "missing data", decision: "Scans without a parcel are kept", method: "ScanDesk#receive", detail: "unknownScans.save(scan);", unclear: "A scan whose code nobody knows", alternatives: ["Keep it", "Refuse it"], look: "" };
    const answer = (label, rule, fits, reason, outcome) => ({ label, rule: "ScanDesk#receive must " + rule, fits, reason, outcome, ifBroken: "Parcels get lost without a trace." });
    const keep = "call unknownScans.save only if parcel == null", first = answer("Match it later", keep, true, "The parcel may be registered later.", "The scan waits in unknownScans.");
    const again = answer("Show it to the staff", keep, true, "Somebody can look for the parcel.", "The scan is listed."), refuse = answer("Refuse the scan", "throw an exception only if parcel == null", false, "The driver notices a wrong label at once.", "The driver sees an error.");
    const ask = answers => ({ situation: "A scan of an unknown code", question: "ScanDesk#receive stores a scan with unknownScans.save when parcel == null. What has to happen with such a scan?", explanation: "The method returns afterwards.", answers });

    const fixed = await logicRun(item, [plan], [ask([first, again]), ask([first, refuse])]);
    assert.match(fixed.prompts.ask[1], /ask for the same behavior/);
    const { question } = fixed.questions[0];
    assert.deepEqual(question.options.map(option => [option.label, option.outcome]), [[first.label, "The scan waits in unknown scans."], [refuse.label, refuse.outcome]]);
    assert.match(question.explanation, /In ScanDesk\.java, method receive\.$/);
    assert.equal(fixed.questions[0].detection.evidence.moment, "A scan of an unknown code");
    assert.equal(question.category, "missing-data");

    // Still one behavior: DevRecall adds the opposite, so that the developer decides something.
    const { questions } = await logicRun(item, [plan], [ask([first, again])]);
    assert.equal(questions[0].question.options.length, 2);
    assert.match(questions[0].question.options[1].requirement, /must call unknownScans\.save regardless of parcel == null/);

    // Whether the code is right is for DevRecall to find out.
    const right = await logicRun(item, [plan], [{ ...ask([first, refuse]), question: "ScanDesk#receive calls unknownScans.save when parcel == null. Is this correct?" }, ask([first, refuse])]);
    assert.match(right.prompts.ask[1], /it asks whether the code is right/);
});

test("a step that was deleted is asked about first, not the rules that were decided before", { timeout: 180000 }, async () => {
    const block = (guard, name) => `        if (${guard}) {\n            awards.add(ActionType.${name});\n        }\n`, more = "newReport.getFoodPercentage() > previousReport.getFoodPercentage()";
    const dirty = '!previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("dirty")', step = "awards.add(ActionType.FRIDGE_REPORTED_DIRTY)";
    const item = { id: "dirty-reward-deleted", undecided: true, at: ["Rules", "getFridgeReportAwards"], edits: [["Rules", block(dirty, "FRIDGE_REPORTED_DIRTY"), ""]], files: {
        "Rules.java": `package demo;\n\npublic class Rules {\n    public List<ActionType> getFridgeReportAwards(StatusReport newReport, StatusReport previousReport) {\n        List<ActionType> awards = new ArrayList<>();\n        if (previousReport == null) {\n            awards.add(ActionType.FRIDGE_REPORT);\n            return awards;\n        }\n${block(more, "FRIDGE_FILLED")}${block('previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("good")', "FRIDGE_CLEANED")}${block(dirty, "FRIDGE_REPORTED_DIRTY")}        awards.add(ActionType.FRIDGE_REPORT);\n        return awards;\n    }\n}\n`,
        "StatusReport.java": "package demo;\n\npublic class StatusReport {\n    private int foodPercentage;\n    private String condition;\n\n    public int getFoodPercentage() {\n        return foodPercentage;\n    }\n\n    public String getCondition() {\n        return condition;\n    }\n}\n" } };
    const saved = (id, requirement) => ({ id, status: "accepted", considerationId: "discovery:" + id, title: "t", reason: "r", requirement, evidence: [], dependencies: [],
        source: { file: "Rules.java", symbol: "demo.Rules#getFridgeReportAwards(StatusReport, StatusReport)", fingerprint: "sha256:other", patternId: "AI_DISCOVERED_CONCERN" } });
    const food = saved("DEC-1", `Rules#getFridgeReportAwards must reward ActionType.FRIDGE_FILLED only if ${more}`);
    // The model speaks of the decided food reward only.
    const point = { decision: "Food reward", method: "Rules#getFridgeReportAwards", detail: `if (${more}) {`, unclear: "Which amount counts", alternatives: ["More food", "Any food"], look: "" };
    const answer = (label, rule, fits) => ({ label, rule: "Rules#getFridgeReportAwards must reward ActionType.FRIDGE_FILLED only if " + rule, fits, reason: "Staff see a fair reward.", ifBroken: "Staff lose points." });
    const ask = { question: "Rules#getFridgeReportAwards calls awards.add for more food. What has to happen for a report?", explanation: "The code adds an award.", answers: [answer("Only more food", more, true), answer("Any food", "newReport.getFoodPercentage() > 0", false)] };

    const { questions } = await logicRun(item, [point], [ask], [], [food]);
    assert.equal(questions[0]?.question.question, 'Today, nothing of its own happens, and there is no FRIDGE_REPORTED_DIRTY, when the condition of previous report is not "dirty" and the condition of new report is "dirty". Should this case count next to FRIDGE_REPORT, FRIDGE_FILLED and FRIDGE_CLEANED, or should nothing come of it?');
    assert.deepEqual(questions[0].question.options.map(option => option.requirement), [`Rules#getFridgeReportAwards must not call ${step}`, `Rules#getFridgeReportAwards must call ${step} only if ${dirty}`]);
    // Put back, on a version that another decision was made on: this case is still open, and one question is enough.
    const back = { ...item, files: { ...item.files, "Rules.java": item.files["Rules.java"].replace(block(dirty, "FRIDGE_REPORTED_DIRTY"), "") } };
    back.edits = [["Rules", block('previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("good")', "FRIDGE_CLEANED"), block('previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("good")', "FRIDGE_CLEANED") + block(dirty, "FRIDGE_REPORTED_DIRTY")]];
    const again = await logicRun(back, [point], [ask], [], [food]);
    assert.equal(again.questions.length, 1, JSON.stringify(again.questions.map(({ question }) => question.question)));
    assert.match(again.questions[0].question.question, /^Today, FRIDGE_REPORTED_DIRTY counts when /);
    // The condition went with the step. Without any decision it is still one question.
    const first = await logicRun(item, [point], [ask]);
    assert.equal(first.questions.filter(({ question }) => question.question.includes("there is no FRIDGE_REPORTED_DIRTY")).length, 1);
    assert.ok(!first.questions.some(({ question }) => /no longer/.test(question.question)));
    // Once that is decided, it is not asked again.
    const settled = await logicRun(item, [point], [ask], [], [food, saved("DEC-2", `Rules#getFridgeReportAwards must not call ${step}`)]);
    assert.ok(!settled.questions.some(({ question }) => question.question.includes("FRIDGE_REPORTED_DIRTY") || question.question.includes("no longer")));
});

test("the first question is about what the file is there for, never about two equal values", { timeout: 180000 }, async () => {
    // A help desk, a parking garage and a parcel shop: nothing here is made for one file.
    const code = (name, params, body) => `package demo;\n\npublic class ${name} {\n    public List<String> ${params} {\n        List<String> found = new ArrayList<>();\n${body}        return found;\n    }\n}\n`;
    const part = (guard, call) => `        if (${guard}) {\n            ${call};\n        }\n`;
    const files = [
        ["HelpDesk", "toTell", "toTell(Ticket ticket, Ticket last)", [["ticket.getPriority() > last.getPriority()", "found.add(Contact.ON_CALL)"], ['ticket.getCustomer().equals("key")', "found.add(Contact.ACCOUNT_MANAGER)"]], "ON_CALL and ACCOUNT_MANAGER"],
        ["Garage", "leave", "leave(Stay stay, Stay booked)", [["stay.getHours() > booked.getHours()", "found.add(Fee.EXTRA_TIME)"], ["stay.isTicketLost()", "found.add(Fee.LOST_TICKET)"], ['stay.getPlace().equals("charger")', "found.add(Fee.CHARGING_PLACE)"]], "EXTRA_TIME, LOST_TICKET and CHARGING_PLACE"]];
    for (const [name, method, params, parts, listed] of files) {
        const M = `${name}#${method}`, [[guard, call]] = parts, item = { id: name, undecided: true, at: [name, method], edits: [], files: { [name + ".java"]: code(name, params, parts.map(([when, does]) => part(when, does)).join("")) } };
        const answer = (label, rule, fits) => ({ label, rule: `${M} must ${rule}`, fits, reason: "People are treated the same.", ifBroken: "Somebody is forgotten.", outcome: label });
        // What a real run came up with.
        const equal = { question: `${M} calls ${call} only if ${guard}. What has to happen at the exact threshold?`, explanation: "Both are compared.", answers: [answer("Only when it is more", `call ${call} only if ${guard}`, true), answer("Require a minimum increase", `call ${call} only if it grows by more than a threshold (e.g., > 10%)`, false)] };
        const limit = { level: "case", decision: "Values at the exact threshold do not count", method: M, detail: `if (${guard}) {`, unclear: "The values are equal", alternatives: ["Count", "Do not count"], look: "" };
        const own = await logicRun(item, [limit], [equal]);
        assert.match(own.prompts.read[0], /"toldApart":\[\{"method":/);
        assert.match(own.prompts.ask[1], /two values that happen to be equal/);
        assert.deepEqual(own.questions.slice(0, 1).map(({ question }) => question.question), [`Today, ${listed} each count on their own. When several of these cases apply at once, should each of them count, or only one?`]);

        // Every case that nobody decided gets its question too, and none is about equal values.
        assert.ok(own.questions.length > 1 && own.questions.slice(1).every(({ question }) => /Should this case count next to /.test(question.question)));

        // A good question of the model is taken as it is, ahead of single cases.
        const [first, second] = parts.map(([, does]) => does), both = { question: `${M} calls ${first} and ${second} independently. Which of them has to come of it when both cases apply?`, explanation: "Each has a condition of its own.", answers: [answer("Both, each counts", `call ${first} and ${second} independently of each other`, true), answer("Only the first", `not call ${second} when it calls ${first}`, false)] };
        const { questions, prompts } = await logicRun(item, [limit, { ...limit, level: "purpose", decision: "Each case counts", detail: first, unclear: "Both at once" }], [both]);
        assert.match(questions[0].question.question, /^This code calls add [A-Z_ a-z]+ independently\. Which of them/);
        assert.match(prompts.ask[0], /what the code is there for/);
        // An answer with a made-up number is not offered.
        const number = await logicRun(item, [{ ...limit, level: "purpose", decision: "Each case counts", detail: first, unclear: "Both at once" }], [{ ...both, answers: [...both.answers, answer("From ten percent on", `call ${first} only if it grows by 10 percent, otherwise not`, false)] }]);
        assert.ok(!JSON.stringify(number.questions).includes("ten percent"));
    }
});

test("the code explains itself first: every review case gets its topic from the code, with what stands around it", { timeout: 240000 }, async () => {
    const byId = id => REVIEW_CASES.find(item => item.id === id), first = {}, prompts = {};
    // The model explains nothing and has no question. DevRecall still knows what to ask.
    for (const item of SEEN_REVIEW) { const run = await logicRun(item, [], [{}]); first[item.id] = run.questions[0]?.question; prompts[item.id] = run.prompts; }
    for (const { id } of SEEN_REVIEW) assert.ok(first[id], id);
    const [read] = prompts["rewards-dirty-undecided"].read;
    // Where the rewards end up and what they are worth.
    assert.match(read, /FRIDGE_CLEANED\(15[\s\S]*FRIDGE_REPORTED_DIRTY\(5/);
    assert.match(read, /"usedBy":\["RewardsConsumer: [\s\S]*RewardsWriter: [\s\S]*getPoints\(\)/);
    assert.match(read, /People look after shared fridges/);
    assert.ok(!/decided|conflict/i.test(read.slice(read.indexOf("INPUT:"), read.indexOf("\nFILE:"))), "it only explains");
    assert.match(first["rewards-dirty-undecided"].question, /FRIDGE_REPORTED_DIRTY counts when/);
    // The method itself did not change here, only a field.
    assert.match(first["download-limit-raised"].question, /^For readers, the value was 5 until now and is 500 since this change\. Which of the two should be the rule\?$/);
    assert.match(first["points-corrected-by-admins"].question, /Okta_Admins/);
    assert.match(first["messages-throttled"].question, /^Today, /);
    // Nobody has to read code to answer.
    for (const { question, options } of Object.values(first)) for (const text of [question, ...options.map(option => option.label)]) assert.doesNotMatch(text, /[{}();!#]|&&|\|\||\b[a-z]\w*\.[a-z]|It stops|It goes on|dealt with/, text);
    assert.ok(!Object.values(first).some(({ question }) => /than this setting allows for/.test(question)));

    // The question from the demo that was not valid: it leaves the topic, so DevRecall asks its own.
    const M = "Rules#getFridgeReportAwards", answer = (label, rule, fits) => ({ label, rule: `${M} must ${rule}`, fits, reason: "Rewards stay fair.", ifBroken: "Points are lost.", outcome: "No additional rewards are given" });
    const same = await logicRun(byId("rewards-dirty-undecided"), [], [{ situation: "Nothing is new", question: `${M} rewards only FRIDGE_REPORT when the new report has the same food percentage and condition as the previous report. What has to happen then?`, explanation: "e",
        answers: [answer("Additional rewards", "call awards.add(ActionType.FRIDGE_REPORT) only", true), answer("Nothing", "not call awards.add when nothing changed", false)] }]);
    assert.ok(same.questions.length && same.questions.every(({ question }) => !/same food percentage/.test(question.question)));

    // A lock: without it the count is wrong. That is told in the background, and nobody is asked about it.
    const lock = { what: "one worker counts at a time", method: "ReportImport#importOne", code: "synchronized (this) {", protects: "the number of finished reports", without: "Two workers count one report." };
    const locked = await logicRun(byId("workers-share-totals"), { mechanisms: [lock], open: [choice({ decision: "A report that cannot be saved is lost", method: "ReportImport#importOne", detail: "store.save(report);", unclear: "The store does not answer while a report is loaded", alternatives: ["The report is lost", "It is loaded again the next night"], look: "" })] }, [{}]);
    assert.ok(locked.prompts.ask.every(prompt => /Protects the number of finished reports \(a guess\)/.test(prompt) && !/The decision: [^\n]*synchronized/.test(prompt)));
});

test("a choice the model names is asked about, also when a mechanism stands on the same line", { timeout: 240000 }, async () => {
    const album = REVIEW_CASES.find(item => item.id === "photo-removed-by-member"), line = "boolean allowed = photo.getUploadedBy().equals(userId) || album.isShared();", M = "AlbumService#remove";
    const plan = { mechanisms: [{ what: "Authorization check", method: M, code: line, protects: "photos", without: "Everybody deletes photos." }],
        open: [choice({ decision: "Photos in shared albums can be deleted by any member", method: M, detail: line, unclear: "A member deletes a photo that somebody else uploaded", causedBy: "a member of the album", alternatives: ["Any member can delete it", "Only the one who uploaded it can delete it"], look: "" })] };
    const today = `${M} must call photos.delete(photo) only if photo.getUploadedBy().equals(userId) || photo.getAlbum().isShared()`;
    // As in the real run: no answer describes the code, and one needs somebody the project does not know.
    const answer = (label, rule, needs = "") => ({ label, rule: `${M} must ${rule}`, outcome: label, fits: false, needs, reason: "Uploaders keep their photos.", ifBroken: "Photos of other people are gone." });
    const ask = { situation: "A member deletes a photo that somebody else uploaded", question: "In a shared album, a member deletes a photo that somebody else uploaded. Who should be able to delete it?", explanation: "The album is shared.",
        answers: [answer("Only the uploader", "call photos.delete only if photo.getUploadedBy().equals(userId)"), answer("The security team decides", "leave the photo in place", "security team")] };
    const { questions, prompts, steps } = await logicRun(album, plan, [ask]);
    assert.equal(questions[0].question.question, ask.question);
    assert.deepEqual(questions[0].question.options.map(option => option.requirement), [`${today}. Reason: Somebody gains from it.`, `${M} must call photos.delete only if photo.getUploadedBy().equals(userId). Reason: Uploaders keep their photos.`]);
    assert.ok(prompts.ask[0].includes(`read from the code: ${today}`));
    assert.match(prompts.ask[0], /Who or what brings it about: a member of the album/);
    assert.equal(prompts.probe.length, 0, "no function without something to look for");
    assert.ok(!steps.some(step => step.code));

    // Refused twice: DevRecall still asks, about the same choice.
    const refused = await logicRun(album, plan, [{ ...ask, question: "What has to happen when the setting is changed?" }]);
    assert.equal(refused.questions[0].question.question, "Today, this is the rule: Photos in shared albums can be deleted by any member. Which rule should hold?");
    assert.equal(refused.questions[0].question.options[0].requirement, `${today}. Reason: Somebody gains from it.`);

    // "This can't happen" is remembered: the model hears of it, and the question does not come back.
    const { moment } = questions[0].detection.evidence;
    assert.equal(moment, ask.situation);
    const impossible = new DecisionBuilder().build(questions[0], { label: "This can't happen", reason: `This can't happen: ${moment}.`, consequence: "", currentCodeImpact: "", intentConfirmed: false, dismissed: true, condition: null }, path.dirname(questions[0].detection.filePath));
    assert.equal(impossible.status, "dismissed");
    const later = await logicRun(album, plan, [ask], [], [{ ...impossible, source: { ...impossible.source, file: "AlbumService.java", fingerprint: "sha256:other" } }]);
    assert.match(later.prompts.read[0], /"cannotHappen":\["A member deletes a photo that somebody else uploaded\."\]/);
    assert.ok(!later.questions.some(({ question }) => question.question === ask.question));
});

test("several decisions in one change: three are asked, the others stay open, and every question knows them all", { timeout: 180000 }, async () => {
    const contract = REVIEW_CASES.find(item => item.id === "contract-reopened"), point = (name, method, detail, unclear, other) => choice({ decision: name, method: `ContractFlow#${method}`, detail, unclear, alternatives: [name, other], look: "" });
    const plan = { open: [point("Only reviewed contracts can be signed", "sign", 'if (!"REVIEWED".equals(contract.getState())) {', "Somebody signs a contract nobody has looked at", "Everybody can sign at once"),
        point("A signed contract can be reopened", "reopen", 'contract.setState("DRAFT");', "Somebody reopens a contract that both sides signed", "A signed contract stays signed"),
        point("Archived contracts are never reopened", "reopen", 'if ("ARCHIVED".equals(contract.getState())) {', "Somebody needs an old contract again", "Archived contracts can come back")] };
    const { questions, left } = await logicRun(contract, plan, [{}]), { topics } = questions[0].detection.evidence.change;
    assert.equal(questions.length, 3);
    for (const { decision } of plan.open) assert.ok(topics.includes(decision), decision);
    // Nothing that was found gets lost: it is asked now or stays on the list.
    assert.deepEqual([...questions.map(({ detection }) => detection.evidence.change.topic), ...left].sort(), [...topics].sort());
    assert.equal(new Set(questions.map(({ detection }) => detection.evidence.change.id)).size, 1);
});
