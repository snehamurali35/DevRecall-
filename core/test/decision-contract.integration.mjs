// Uses the actual JavaParser via Maven; no AI. From core/: npm run build && node --test test/decision-contract.integration.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgenticDiscoveryService, AnalyzerClient, DecisionBuilder, DecisionStore, DependencyIndex, dependenciesFromInvestigation, linkDependencies, mergeDependencies, planSemanticReviews, reviewChecks } from "../dist/api.js";

const at = relative => fileURLToPath(new URL(relative, import.meta.url));
const food = "Rules#getFridgeReportAwards must call awards.add(ActionType.FRIDGE_FILLED) only if newReport.getFoodPercentage()";
const PLAN = { level: "purpose", decision: "Any food earns FRIDGE_FILLED.", method: "Rules#getFridgeReportAwards", detail: "if (newReport.getFoodPercentage() > 0) {", moment: "Somebody takes food out and sends a report", causedBy: "a user",
    today: { behavior: "The report earns points for food", gain: "People who keep a fridge stocked get points." }, others: [{ behavior: "Only more food earns points", gain: "Only people who bring food get points." }], look: "RewardsConsumer#processReport" };
const ASK = { question: "Rules#getFridgeReportAwards adds ActionType.FRIDGE_FILLED if newReport.getFoodPercentage() > 0. What change in food earns the reward?", explanation: "A report earns points also when somebody took food out.",
    answers: [{ label: "Any food in the fridge counts", rule: `${food} > 0`, fits: true, reason: "People who keep a fridge stocked get points", ifBroken: "Helpers get no points." },
        { label: "The food has to go up", rule: `${food} > previousReport.getFoodPercentage()`, fits: false, reason: "Only people who bring food get points", ifBroken: "Taking food out earns points." }] };
const FUNCTION = { question: "Who decides about the food reward?", name: "users", params: [{ name: "property", value: "foodPercentage" }], code: 'function analyze(data, params) { return {answer: "Who reads it", findings: data.methods.filter(m => m.reads.some(key => key.endsWith("#" + params.property))).map(m => m.owner + "#" + m.name + " reads " + params.property)}; }' };

async function decide(label, prepare = async () => {}) {
    const root = await mkdtemp(path.join(tmpdir(), "devrecall-contract-")), file = path.join(root, "src/main/java/rewards/consumer/Rules.java"), analyzer = new AnalyzerClient(at("../../analyzer/")), log = console.log;
    await cp(at("../../examples/fridge-rewards-demo/src"), path.join(root, "src"), { recursive: true });
    // The demo is there to be changed, so the rule this test is about is put back.
    const rules = await readFile(file, "utf8");
    await writeFile(file, rules.replace("newReport.getFoodPercentage() > previousReport.getFoodPercentage()", "newReport.getFoodPercentage() > 0"));
    await prepare(root);
    const output = await analyzer.analyze(file, root), index = new DependencyIndex(root, (await analyzer.indexProject(root)).sources);
    let functions = [FUNCTION];
    console.log = () => {};
    let questions;
    try {
        questions = await new AgenticDiscoveryService({ generate: async prompt => {
            if (prompt.startsWith("Read this Java file")) return { open: [PLAN] };
            if (prompt.startsWith("DevRecall will ask")) return { questions: functions.splice(0) };
            return prompt.startsWith("Ask the developer of a Java method") ? { evidenceIds: [prompt.match(/^(M\d+\.\w+): /m)[1]], ...structuredClone(ASK) } : { questions: [] };
        } }, { index, isFresh: async () => true, probe: { conflicting: new Set(), isCurrent: async () => true } }).generate(output, root, [], [], 3);
    } finally { console.log = log; }
    // Nothing is decided here, so how the cases belong together is asked first, then case by case.
    const question = questions.find(item => item.question.options.some(option => option.label === label)), option = question.question.options.find(item => item.label === label);
    const decision = new DecisionBuilder().build(question, { label, reason: option.requirement, requirement: option.requirement, consequence: option.consequence, currentCodeImpact: option.currentCodeImpact, intentConfirmed: true, condition: null }, root, output.analysis);
    decision.dependencies = mergeDependencies([...index.captureData(decision), ...index.capture(file, decision.source.symbol)], dependenciesFromInvestigation(question));
    linkDependencies(decision);
    return { root, file, analyzer, decision };
}

test("a decision keeps the question, all answers, the exact code, the investigation and its links", { timeout: 180000 }, async () => {
    const { root, file, analyzer, decision } = await decide("Any food in the fridge counts"), { contract } = decision;
    assert.deepEqual(contract.intent, { label: "Any food in the fridge counts", rule: `${food} > 0`, rationale: "People who keep a fridge stocked get points." });
    const { discovery, scope, implementation } = contract;
    assert.equal(discovery.question, "This code adds FRIDGE_FILLED if the food percentage of new report > 0. What change in food earns the reward?");
    assert.equal(discovery.explanation, ASK.explanation + " In Rules.java, method getFridgeReportAwards.");
    // Which other decisions came with the same change is saved next to it, and where it shows in the code.
    assert.ok(discovery.change.topics.includes(discovery.change.topic) && discovery.change.id, JSON.stringify(discovery.change));
    assert.ok(discovery.change.places.some(place => /FRIDGE_FILLED/.test(place)));
    assert.match(discovery.concern, /^Rules#getFridgeReportAwards has a case of its own for FRIDGE_FILLED: /);
    assert.deepEqual(discovery.alternatives.map(({ label, selected, modelSaysImplemented }) => [label, selected, modelSaysImplemented]), [["Any food in the fridge counts", true, true], ["The food has to go up", false, false]]);
    // The one reward of the five, with its own conditions and the line it stands in.
    const lines = (await readFile(file, "utf8")).split("\n");
    assert.equal(scope.resolved, true);
    assert.equal(scope.subjects.length, 1);
    assert.equal(scope.subjects[0].action, "awards.add(ActionType.FRIDGE_FILLED)");
    assert.deepEqual(scope.subjects[0].when, ["newReport.getFoodPercentage() > 0", "previousReport != null"]);
    assert.match(lines[scope.subjects[0].line - 1], /FRIDGE_FILLED/);
    assert.deepEqual([scope.inputs, scope.data], [["newReport.getFoodPercentage()"], ["rewards.model.StatusReport#foodPercentage"]]);
    assert.ok(scope.others.some(text => text.includes("FRIDGE_CLEANED")) && !scope.others.some(text => text.includes("FRIDGE_FILLED")));
    assert.equal(implementation.detail, "awards.add(ActionType.FRIDGE_FILLED)");
    assert.match(implementation.method, /^public List<ActionType> getFridgeReportAwards\([\s\S]*return awards;\n\}$/);
    assert.match(lines[implementation.location.startLine - 1], /getFridgeReportAwards/);
    assert.equal(lines[implementation.location.endLine - 1], "    }");
    // The function that was written, what it was given and what it found; and what the method did on example inputs.
    const written = discovery.investigation.find(step => step.code);
    assert.deepEqual([written.inputs, written.question], [{ property: "foodPercentage" }, FUNCTION.question]);
    assert.match(written.outcome, /Rules#getFridgeReportAwards reads foodPercentage/);
    assert.deepEqual([...new Set(discovery.behavior.map(row => row.happens))].sort(), [false, true]);
    for (const row of discovery.behavior) assert.equal(row.happens, row.result.includes("FRIDGE_FILLED"), row.result);
    assert.ok(discovery.evidence.length);
    // The input that decides is named too: without an earlier report nothing is filled, whatever the food.
    for (const row of discovery.behavior) if (!row.happens) assert.match(row.inputs, /getFoodPercentage\(\) = 0|previousReport = null/);
    assert.deepEqual(contract.baseline, { assessment: "satisfied", why: "The statement stood behind exactly this condition." });
    const role = name => contract.links.find(link => link.symbol.includes(name))?.role;
    assert.deepEqual([role("#getFoodPercentage"), role("#setFoodPercentage"), role("#sameAs")], ["guard", "producer", "context"]);
    // The analyzer reads decisions.json too and gives everything back as it was, also next to a decision from before.
    const { contract: _, ...before } = { ...decision, id: "DEC-old", considerationId: "discovery:old" };
    await writeFile(path.join(root, "decisions.json"), JSON.stringify({ schemaVersion: 1, decisions: [before] }));
    await new DecisionStore(root).save(decision);
    const { memory } = await analyzer.analyze(file, root);
    assert.deepEqual(memory.decisions.map(item => item.contract), [undefined, JSON.parse(JSON.stringify(contract))]);
    assert.deepEqual((await new DecisionStore(root).load()).decisions[0], JSON.parse(JSON.stringify(before)), "An earlier decision stays as it was");
});

test("an answer the code does not follow is not saved as if it did", { timeout: 180000 }, async () => {
    const { decision } = await decide("The food has to go up");
    assert.equal(decision.contract.baseline.assessment, "unknown", "Only the model said so, no run showed it");
    assert.match(decision.contract.baseline.why, /The model read the code as not doing this/);
    assert.ok(decision.evidence.includes("Evidence: Not in the code yet when it was decided"));
    assert.equal(decision.contract.scope.resolved, false, "The code has no such condition");
    assert.ok(!decision.contract.scope.subjects.length || decision.contract.scope.subjects[0].action.includes("FRIDGE_FILLED"));
});

test("an answer and a clear rule are found again in the real code, and a later save against them is read from it", { timeout: 180000 }, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "devrecall-checked-")), file = path.join(root, "src/main/java/rewards/consumer/Rules.java"), analyzer = new AnalyzerClient(at("../../analyzer/"));
    await cp(at("../../examples/fridge-rewards-demo/src"), path.join(root, "src"), { recursive: true });
    const rules = (await readFile(file, "utf8")).replace("newReport.getFoodPercentage() > previousReport.getFoodPercentage()", "newReport.getFoodPercentage() > 0");
    await writeFile(file, rules);
    const output = await analyzer.analyze(file, root), index = new DependencyIndex(root, (await analyzer.indexProject(root)).sources), facts = [], store = new DecisionStore(root);
    const provider = { generate: async (prompt, schema) => {
        const lineOf = text => prompt.split("\n").find(row => /^Rules\.\d+\t/.test(row) && row.includes(text)).split("\t")[0];
        if (schema.properties.consequences) return { facts: [{ line: lineOf("getFoodPercentage() > 0"), rule: "A report earns points when there is food in the fridge" }], consequences: [], mismatches: [], choices: [{ line: lineOf("getFoodPercentage() > 0"), choice: "Food earns points" }] };
        if (schema.properties.moreIsHarmful) return { question: "Somebody reports a fridge with food in it and earns points. Why is food rewarded?", moreIsHarmful: { reason: "People earn points for an empty fridge", seenAt: lineOf("FRIDGE_FILLED") }, lessIsHarmful: { reason: "Helpers who bring food go away without points", seenAt: lineOf("FRIDGE_FILLED") } };
        return { A: "less", B: "more" };
    } };
    const [question] = await new AgenticDiscoveryService(provider, { index, isFresh: async () => true, probe: { checked: true, onFacts: found => { facts.push(...found); } } }).generate(output, root, [], [], 3);
    const option = question.question.options[1], decision = new DecisionBuilder().build(question, { ...option, condition: null, intentConfirmed: true }, root, output.analysis);
    await store.update(stored => [...stored, ...facts]);
    await store.save(decision);

    await writeFile(file, rules.replace("newReport.getFoodPercentage() > 0", "newReport.getFoodPercentage() > 0 && newReport.getCondition().equals(\"good\")"));
    // The analyzer reads the saved decisions too, so it has to accept what is new in them.
    const later = await analyzer.analyze(file, root), { decisions } = await store.load(), plan = planSemanticReviews({ ...later, memory: { schemaVersion: 1, decisions } }, root, file);
    index.update({ ...later.analysis.sourceFacts, contentFingerprint: later.analyzedContentFingerprint });
    const { broken, notes } = await reviewChecks(plan, decisions, index, root, file, undefined);
    assert.match([...broken.values()][0].headline, /it happens in fewer cases than before/);
    assert.deepEqual(notes, [], "the warning about the decision says it already");
    // Without the decision there is only a note.
    const alone = await reviewChecks({ jobs: [], unchanged: [], unavailable: [] }, decisions.filter(d => d.status === "observed"), index, root, file, undefined);
    assert.equal(alone.broken.size, 0);
    assert.match(alone.notes[0], /nobody confirmed, has changed/);
});
