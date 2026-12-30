import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { contradicted, mechanismTopic, mechanismsOf, partsOf, projectSummary, settingsOf, understood } from "../dist/discovery/Understanding.js";
import { discoveryFingerprint, methodFingerprint } from "../dist/discovery/DiscoveryEvidence.js";
import { everyday } from "../dist/discovery/SpecificQuestions.js";
import { decidedAlready } from "../dist/discovery/AnswerCheck.js";
import { groundedAnswers, improvable, logicQuestion } from "../dist/discovery/QuestionWording.js";
import { rate } from "../eval/questions.mjs";

const method = (name, more = {}) => ({ symbol: `demo.Desk#${name}()`, className: "demo.Desk", methodName: name, lineNumber: 1, annotations: [], unresolvedAnnotations: [], calls: [], hasBody: true, ...more });
const code = `package demo;

public class Desk {

    private static final int WORKERS = 4;

    private static final Logger LOG = LoggerFactory.getLogger(Desk.class);

    @Value("\${desk.limit:5}")
    private int limit;

    private final ExecutorService pool = Executors.newFixedThreadPool(WORKERS);

    private final Semaphore slots;

    private final Printer printer;

    private int done;

    public Desk(@Value("\${desk.slots:3}") int size, Printer printer) {
        this.slots = new Semaphore(size);
        this.printer = printer;
    }

    public boolean print(User user, Page page) {
        boolean allowed = user.isStaff() || page.isPublic();
        if (!allowed) {
            throw new SecurityException("not yours");
        }
        if (page == null) {
            return false;
        }
        LOG.info("limit " + limit);
        try {
            pool.submit(() -> printer.print(page));
            page.setPrinted(true);
        } catch (RejectedException e) {
            retry.later(page);
        }
        synchronized (this) {
            done = done + 1;
        }
        return slots.tryAcquire();
    }
}
`;

test("what a method works with outside itself is read, and a new value is a change", () => {
    assert.deepEqual(settingsOf(code, method("print")), ['@Value("${desk.limit:5}") limit', "pool = Executors.newFixedThreadPool(WORKERS); WORKERS = 4", 'slots = new Semaphore(size) with @Value("${desk.slots:3}")']);
    const [before, after] = [code, code.replace("WORKERS = 4", "WORKERS = 40")].map(text => method("print", { settings: settingsOf(text, method("print")) }));
    assert.notEqual(discoveryFingerprint(before), discoveryFingerprint(after));
    // Decisions saved before stay comparable.
    assert.equal(methodFingerprint(before), methodFingerprint(method("print")));
});

test("the structure shows what depends on what, without a list of topics", () => {
    const found = mechanismsOf(method("print", { annotations: ["java.lang.Override", "demo.OnlyStaff"], annotationValues: ['Limited("exports")'] }), code), of = kind => found.filter(item => item.kind === kind);
    assert.deepEqual(of("annotation").map(item => item.code), ['@Limited("exports")', "@OnlyStaff"]);
    // A null check is no rule of the business.
    assert.deepEqual(of("guard").map(item => item.text), ['"if (!allowed)", where allowed = user.isStaff() || page.isPublic(), ends with throw before pool.submit and printer.print']);
    assert.equal(of("around")[0].covers, "done = done + 1");
    assert.match(of("failure")[0].text, /^when pool\.submit and printer\.print fails with RejectedException, it does this: retry\.later\(page\);$/);
    assert.equal(of("setting").length, 3);
    const changed = mechanismTopic("Desk#print", of("setting")[1], undefined, "pool = Executors.newFixedThreadPool(WORKERS); WORKERS = 2");
    assert.deepEqual(changed.plain.answers.map(answer => answer.label), ["4, the new value", "2, the value from before"]);
});

test("what the model says stays only as far as the code bears it out", () => {
    assert.match(contradicted("Staff get 30 points.", "CLEANED(15)"), /30 is nowhere/);
    assert.match(contradicted("printer.print is called before pool.submit.", "pool.submit(x); printer.print(y);"), /pool\.submit comes before/);
    assert.equal(contradicted("Staff get 15 points.", "CLEANED(15)"), undefined);
    const mechanisms = mechanismsOf(method("print"), code).map(mechanism => ({ method: "Desk#print", mechanism }));
    const { purpose, known, mechanisms: kept, dropped } = understood({ purpose: "Prints pages for staff. It allows 77 pages a day.", affected: "Staff",
        cases: [{ case: "awards.add(Made.UP)", happens: "x", why: "y" }],
        mechanisms: [{ what: "one at a time", method: "Desk#print", code: "synchronized (this) {", protects: "the counter", without: "Two pages count as one.", settings: "" }, { what: "made up", method: "Desk#print", code: "redis.lock(page)", protects: "x", without: "", settings: "" }], open: [] },
        { code, around: "", cases: [{ method: "Desk#print", code: "retry.later(page)", when: "" }], mechanisms, own: () => code });
    assert.equal(purpose, "Prints pages for staff.");
    assert.deepEqual(kept.map(item => item.what), ["one at a time"]);
    assert.equal(dropped.length, 3);
    assert.ok(known.some(text => /runs only inside synchronized \(this\) \(read from the code\)\. Protects the counter \(a guess\)\. Without it: Two pages count as one \(a guess\)$/.test(text)), known.join("\n"));
    // Nothing usable is no reason to fail.
    for (const reply of [undefined, {}, { cases: "x", mechanisms: [null], open: 3 }]) assert.deepEqual(understood(reply, { code, around: "", cases: [], mechanisms, own: () => "" }).open, []);
    assert.equal(projectSummary("# Desk\n\nPrints pages.\n\n## Install\n\nrun it"), "# Desk Prints pages.");
});

test("a rule for one case is not taken for the rule of another case", () => {
    const rule = (constant, when) => `Rules#awards must call awards.add(ActionType.${constant}) only if ${when}`, cleaned = rule("CLEANED_UP", 'old.getState().equals("dirty") && now.getState().equals("good")');
    assert.equal(decidedAlready(rule("REPORTED_DIRTY", '!old.getState().equals("dirty") && now.getState().equals("dirty")'), [cleaned]), undefined);
    assert.equal(decidedAlready(cleaned, [cleaned]), cleaned);
});

test("questions are marked as valid or not, and marks are kept", async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "rate-")), "questions.json"), question = text => ({ question: { question: text, options: [{ label: "a" }, { label: "b" }] } });
    await writeFile(file, JSON.stringify({ rows: [{ id: "one", about: "Counts things.", code: "int count;", found: [question("A?"), question("B?")] }, { id: "two", found: [question("C?")] }, { id: "three", found: [] }] }));
    // "wording" is no mark: it is asked again. The answers are marked on their own.
    const replies = ["y", "n", "too vague", "wording", "n", "about nothing", "q"], lines = [];
    assert.deepEqual(await rate(file, async () => replies.shift(), text => lines.push(text)), { valid: 1, rated: 2, all: 3, answers: 0 });
    assert.match(lines.join("\n"), /Please type y, n or q[\s\S]*1 of 2 marked questions are valid, 1 not marked yet\. 0 of 1 valid ones have good answers\.[\s\S]*not valid, one: B\?\n {6}about nothing[\s\S]*weak answers, one: A\?\n {6}too vague[\s\S]*no question for: three/);
    assert.match(lines.join("\n"), /one: Counts things\.\n\n {2}\| int count;/);
    assert.deepEqual((await rate(file, async () => "y", () => {})), { valid: 2, rated: 3, all: 3, answers: 1 });
    assert.equal(JSON.parse(await readFile(file, "utf8")).rows[0].found[1].rating.note, "about nothing");
});

test("a point becomes a topic when it has a moment and another behavior that somebody gains from", () => {
    const point = more => ({ kind: "rule", decision: "A member may delete any photo of a shared album", method: "Desk#print", detail: "page.isPublic()", moment: "A member deletes a photo of somebody else", causedBy: "a member of the album", look: "",
        today: { behavior: "The photo is gone", gain: "Members keep the album tidy." }, others: [{ behavior: "Only the owner may delete it", gain: "Owners do not lose photos." }], ...more });
    const { open, dropped } = understood({ open: [point(), point({ causedBy: "nobody", decision: "Nobody waits" }), point({ moment: "" }), point({ others: [{ behavior: "The counter is wrong", gain: "" }] }), point({ others: ["b"] })] },
        { code, around: "", cases: [], mechanisms: [], own: () => code });
    assert.deepEqual(open.map(item => [item.unclear, item.causedBy, item.alternatives, item.gains]), ["a member of the album", undefined].map(who => ["A member deletes a photo of somebody else", who, ["The photo is gone", "Only the owner may delete it"], ["Members keep the album tidy.", "Owners do not lose photos."]]));
    // "nobody" does not make a point go away. What is dropped is told with its reason.
    assert.match(dropped.join("\n"), /no moment in which it shows[\s\S]*only one behavior that somebody could want/);
    // Other quotation marks are the same line.
    assert.equal(understood({ open: [point({ detail: "when('pages')" })] }, { code: 'when("pages");', around: "", cases: [], mechanisms: [], own: () => "" }).open[0].detail, 'when("pages");');
});

test("the answer for today's code comes from DevRecall, and no answer needs what the project does not have", () => {
    const today = 'Flow#sign must call contract.setState("SIGNED") only if "REVIEWED".equals(contract.getState())', item = { method: "Flow#sign", decision: "Only reviewed contracts are signed", detail: 'if (!"REVIEWED".equals(contract.getState())) {', unclear: "Somebody signs a draft", alternatives: ["The draft is refused", "It is signed as well"], gains: ["Lawyers see every contract first.", "Customers sign at once."], today, look: "" };
    const known = 'class Flow { void sign(Contract contract) { if (!"REVIEWED".equals(contract.getState())) { throw new IllegalStateException("not reviewed"); } contract.setState("SIGNED"); contracts.save(contract); } }';
    const answer = (label, rule, fits, needs = "") => ({ label, rule: "Flow#sign must " + rule, fits, needs, reason: "Customers gain.", ifBroken: "Drafts are signed." }), sign = answer("It is signed as well", 'call contract.setState("SIGNED") for every contract', false);
    const rules = answers => groundedAnswers(item, { answers }, known).answers.map(given => [given.label, given.rule, given.fits]);
    // Nothing describes the code, or it says more than the code does.
    for (const wrong of [answer("Tell the user", "throw an exception with a helpful message and notify the customer about the invalid contract", true), answer("Write it down", "record the attempt", false)])
        assert.deepEqual(rules([wrong, sign])[0], ["The draft is refused", today, true]);
    assert.deepEqual(rules([answer("Only reviewed ones", 'call contract.setState("SIGNED") if it is reviewed', true), sign])[0], ["Only reviewed ones", today, true]);
    // A team or a call that is nowhere is no choice.
    const { answers, left } = groundedAnswers(item, { answers: [answer("Ask the maintenance team", "leave the contract as it is", false, "maintenance team"), answer("Send a mail", "call mailer.sendWarning(contract)", false), sign] }, known);
    assert.deepEqual(answers.map(given => given.label), ["The draft is refused", sign.label]);
    assert.deepEqual(left, ["maintenance team", "sendWarning"]);
});

test("a question tells a moment, not work on the code", () => {
    const item = { method: "Flow#sign", decision: "d", detail: "MAX_ATTEMPTS", unclear: "u", alternatives: [], look: "" }, ask = question => logicQuestion(item, "M1", { question, explanation: "e", situation: "s", answers: [] }, method("sign"), ["code"]);
    for (const question of ["The job counts attempts. What has to happen when MAX_ATTEMPTS is increased or decreased?", "What has to happen when there is more to do than this setting allows for, or the setting is changed?", "The status is PAID. What has to happen if it needs to follow additional criteria?"]) assert.match(ask(question), /it asks about changing the code/, question);
    for (const question of ["An admin changes the points of a user to -50. What should happen to the points?", "A user updated a report twice. Which one counts?"]) assert.ok(!/changing the code/.test(ask(question)), question);
});

test("a question stays with the moment DevRecall chose", () => {
    const item = { method: "PointsAdmin#setPoints", decision: "What a correction below zero does", detail: "table.write(userId, points)", unclear: "Staff type a negative number of points for a member", causedBy: "staff",
        now: { behavior: "The balance goes below zero", gain: "" }, alternatives: ["The balance goes below zero", "The correction is refused"], look: "" };
    const ask = question => logicQuestion(item, "M1", { question, explanation: "e", situation: "", answers: [] }, method("setPoints"), ["code"]);
    assert.match(String(ask("What has to happen when somebody without the admin group calls PointsAdmin#setPoints?")), /about something else/);
    assert.doesNotMatch(String(ask("What should happen when staff enter a negative number of points for a member?")), /about something else/);
});

test("a question is worded for people, and saves exactly the rule its label tells", () => {
    assert.equal(everyday('NotifyClient#send stops before gateway.send when !slots.tryAcquire()').match(/[#!()]|\w\.\w/), null);
    assert.equal(everyday('An admin gives FRIDGE_CLEANED in "Rules.java".'), 'An admin gives FRIDGE_CLEANED in "Rules.java".');
    const today = 'Board#price must return last.get(article) only if shop.fetch fails', item = { method: "Board#price", decision: "The last price is shown", detail: "return last.get(article);", unclear: "The shop does not answer while a customer looks at an article", now: { behavior: "The last known price is shown", gain: "Customers always see a price." }, alternatives: ["The last known price is shown", "No price is shown"], gains: [], today, look: "" };
    const code = "class Board { BigDecimal price(String article) { try { return shop.fetch(article); } catch (ShopDown e) { return last.get(article); } } }";
    // From a real run: the first answer was about another behavior than the code has. It would have saved the opposite of its label.
    const { answers } = groundedAnswers(item, { answers: [{ label: "Return a default price", rule: "Board#price must return a default price", fits: false, reason: "Nobody sees an old price.", ifBroken: "Old prices are shown." }] }, code);
    assert.deepEqual([answers[0].label, answers[0].rule, answers[0].reason], ["The last known price is shown", today, "Customers always see a price."]);
    const row = { question: "The shop does not answer while a customer looks at an article. Should the last known price be shown always, or no price?", explanation: "The last price is kept.", evidenceIds: ["M1"], answers: [
        { label: "The last known price is shown", rule: today, fits: true, reason: "Customers always see a price.", ifBroken: "Customers see nothing." },
        { label: "No price is shown", rule: "Board#price must return null when shop.fetch fails", fits: false, reason: "Nobody buys at an old price.", ifBroken: "Orders come in at old prices." },
        { label: "Something else", rule: "", fits: false, reason: "", ifBroken: "" }] };
    const question = logicQuestion(item, "M1", row, method("price"), [code]);
    assert.deepEqual(question.options?.map(option => option.label), ["The last known price is shown", "No price is shown"], JSON.stringify(question));
    assert.equal(improvable(question, row), undefined);
    assert.match(improvable({ ...question, question: "What should happen when the semaphore check fails?" }, row), /says what the code does inside/);
});

test("the parts of a method are listed for the model, with everybody a check lets through", () => {
    const album = `class Album {\n    void remove(String user, Photo photo) {\n        boolean allowed = photo.getOwner().equals(user) || photo.isShared();\n        if (!allowed) {\n            throw new SecurityException("no");\n        }\n        photos.delete(photo);\n    }\n}`;
    const facts = { ...method("remove"), symbol: "demo.Album#remove(String,Photo)", className: "Album", code: album }, parts = partsOf(facts, album, []);
    assert.ok(parts.some(part => part.way && /isShared/.test(part.way)), JSON.stringify(parts));
});
