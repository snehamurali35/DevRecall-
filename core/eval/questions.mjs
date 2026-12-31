#!/usr/bin/env node
/** npm run questions -- [--case id] [--changes] [--known] [--review [--continue]] [--rate] [--compare] [--list] [--verbose]. Shows the questions discovery asks about the logic of a saved file. */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AgenticDiscoveryService, DependencyIndex, topicOf } from "../dist/api.js";
import { unspecific } from "../dist/discovery/SpecificQuestions.js";
import { CASES } from "./cases.mjs";
import { LOGIC_CASES, LOOKED_INTO, QUESTION_CASES, REVIEW_CASES, SEEN_CASES, SEEN_LOGIC_CASES } from "./question-cases.mjs";
import { plan, prepare } from "./evaluate.mjs";

/** Used while improving the questions, so they no longer show how it does on something new. */
const KNOWN = ["senior-exact-age", "expense-skips-manager", "charge-before-reserving", "heavy-order-pays", "stock-release-forgotten", ...[...SEEN_CASES, ...SEEN_LOGIC_CASES, ...LOOKED_INTO].map(item => item.id)];

/** Discovery for one case, as after a save in the editor. With `probe` the decision of the case is known too, and verification has reported the conflicts it should. */
export async function discover(prepared, provider, { probe = true, checked = false, onFacts = () => {}, onStep = () => {}, onOpen = () => {}, decided = [] } = {}) {
    const { item, root, old, now } = prepared, { decision } = item.undecided ? {} : plan(prepared);
    const source = now.find(entry => entry.filePath === path.join(root, item.at[0] + ".java"));
    const method = source.methods.find(entry => entry.methodName === item.at[1]);
    const accepted = item.accepted?.map((requirement, i) => ({ id: `DEC-${i + 1}`, status: "accepted", considerationId: "discovery:earlier-" + i, title: requirement, reason: requirement, requirement, category: "business-rule", condition: null, consequence: "", evidence: [], dependencies: [],
        source: { file: item.at[0] + ".java", symbol: method.symbol, fingerprint: "sha256:earlier", patternId: "AI_DISCOVERED_CONCERN" } })) ?? decided;
    const output = { analysis: { detections: [], deploymentContext: null, sourceFacts: item.undecided ? source : { ...source, methods: [method] } }, memory: { schemaVersion: 1, decisions: probe && !item.undecided ? [decision] : accepted }, verificationResults: [] };
    const service = new AgenticDiscoveryService(provider, { index: new DependencyIndex(root, now), isFresh: async () => true,
        ...(probe ? { probe: { before: old.find(entry => entry.filePath === source.filePath), conflicting: new Set(item.expect === "conflict" && !item.undecided ? [decision.id] : []), isCurrent: async () => true, checked, onFacts, onStep, onOpen } } : {}) });
    return { method, questions: await service.generate(output, root, [], [], 3) };
}

/** The file as it was saved, without the package and imports, for the one who marks the questions. */
const shownCode = ({ item, root, now }) => (now.find(entry => entry.filePath === path.join(root, item.at[0] + ".java"))?.code ?? "").replace(/^(?:package|import)[^\n]*\n+/gm, "").trim();

/** The same test for both ways of asking. Before, the label of the answer was what got saved. */
export function score(method, questions) {
    // A question about a moment is told in everyday words; the code it is about is recorded next to it.
    const precise = questions.filter(({ question, detection }) => !unspecific(`${question.question} ${detection.evidence.moment ? `(${method.symbol.replace(/^.*\.(?=\w+#)|\(.*$/g, "")}: ${detection.evidence.process?.code ?? ""})` : ""}`, question.options.filter(option => !option.keepsEarlier).map(option => ({ ...option, requirement: option.requirement ?? option.label })),
        [...detection.evidence.citations, question.question, question.explanation], detection.evidence.citations, method));
    return { questions: questions.length, precise: precise.length, withCase: questions.filter(q => q.detection.evidence.example).length };
}

/** The developer marks each question, and its answers on their own. Asked in the terminal after a run, or later with --rate; what was marked before stays. */
export async function rate(file, ask, print = console.log) {
    const saved = JSON.parse(await readFile(file, "utf8")), all = saved.rows.flatMap(row => row.found.map(found => ({ row, found }))), open = all.filter(({ found }) => !found.rating);
    // Anything else than an answer is asked again, so that no mark gets lost.
    const mark = async text => {
        for (;;) {
            const reply = (await ask(`  ${text} y = yes, n = no, Enter = skip, q = stop: `)).trim().toLowerCase();
            if (reply === "" || /^(?:y|yes|n|no|q|quit)$/.test(reply)) return reply[0];
            print("  Please type y, n or q, or press Enter. After n you can write what is wrong.");
        }
    };
    const why = async reply => { const note = reply === "n" ? (await ask("  What is wrong? A few words, or Enter: ")).trim() : ""; return note ? { note } : {}; };
    let shown;
    for (const [i, { row, found }] of open.entries()) {
        const { question, detection } = found;
        if (row !== shown && row.code) print(`\n${"=".repeat(70)}\n${row.id}${row.about ? `: ${row.about}` : ""}\n\n${row.code.split("\n").map(line => "  | " + line).join("\n")}`);
        shown = row;
        print(`\n${i + 1} of ${open.length}, ${row.id}\n  ${question.question}\n${question.options.map(option => `    - ${option.label}${/^The current code (?:already )?does this/.test(option.currentCodeImpact ?? "") ? " (as the code does today)" : ""}`).join("\n")}${detection?.evidence?.moment ? "\n    - This can't happen" : ""}`);
        for (const place of detection?.evidence?.change?.places ?? []) print("    in the code: " + place.trim());
        // What the code tells anyway is not worth a question, however good it sounds.
        const looksFor = question.options.filter(option => option.check);
        if (looksFor.length) print("    " + question.explanation);
        for (const option of looksFor) print(`    later code is checked for "${option.label}": ${option.check.looksFor}`);
        const obvious = looksFor.length ? await mark("Is the answer already clear from the code?") : undefined;
        if (obvious === "q") break;
        const valid = await mark("Is the question worth deciding for this code?");
        if (valid === "q") break;
        if (!valid) continue;
        found.rating = { valid: valid === "y", ...(obvious ? { obvious: obvious === "y" } : {}), ...await why(valid) };
        await writeFile(file, JSON.stringify(saved, null, 2));
        // Answers to a question nobody needs say nothing.
        const good = valid === "y" ? await mark("Are the answers good, so that you could pick one?") : undefined;
        if (good === "q") break;
        if (!good) continue;
        const { note } = await why(good);
        Object.assign(found.rating, { answers: good === "y", ...(note ? { answersNote: note } : {}) });
        await writeFile(file, JSON.stringify(saved, null, 2));
        const fit = looksFor.length ? await mark("Does each check fit its answer?") : undefined;
        if (fit === "q") break;
        if (!fit) continue;
        const { note: checksNote } = await why(fit);
        Object.assign(found.rating, { checks: fit === "y", ...(checksNote ? { checksNote } : {}) });
        await writeFile(file, JSON.stringify(saved, null, 2));
    }
    const rated = all.filter(({ found }) => found.rating), valid = rated.filter(({ found }) => found.rating.valid), judged = valid.filter(({ found }) => found.rating.answers !== undefined), weak = judged.filter(({ found }) => !found.rating.answers);
    print(`\n${valid.length} of ${rated.length} marked questions are valid${rated.length < all.length ? `, ${all.length - rated.length} not marked yet` : ""}.${judged.length ? ` ${judged.length - weak.length} of ${judged.length} valid ones have good answers.` : ""}`);
    const count = (key, value) => rated.filter(({ found }) => found.rating[key] === value).length;
    if (count("obvious", true) + count("obvious", false)) print(`  ${count("obvious", true)} of ${count("obvious", true) + count("obvious", false)} were already clear from the code.`);
    if (count("checks", true) + count("checks", false)) print(`  ${count("checks", true)} of ${count("checks", true) + count("checks", false)} have checks that fit their answers.`);
    for (const { row, found } of rated.filter(({ found }) => found.rating.checks === false)) print(`  a check does not fit, ${row.id}: ${found.question.question}${found.rating.checksNote ? "\n      " + found.rating.checksNote : ""}`);
    for (const { row, found } of rated.filter(({ found }) => !found.rating.valid)) print(`  not valid, ${row.id}: ${found.question.question}${found.rating.note ? "\n      " + found.rating.note : ""}`);
    for (const { row, found } of weak) print(`  weak answers, ${row.id}: ${found.question.question}${found.rating.answersNote ? "\n      " + found.rating.answersNote : ""}`);
    const silent = saved.rows.filter(row => !row.found.length).map(row => row.id);
    if (silent.length) print(`  no question for: ${silent.join(", ")}`);
    return { valid: valid.length, rated: rated.length, all: all.length, answers: judged.length - weak.length };
}
/** Reviews of another format hold other questions and are not continued. */
const REVIEW_FORMAT = 4;
/** The last review, when some of its files are missing or failed. */
export async function unfinished(folder, ids) {
    const last = (await readdir(folder).catch(() => [])).filter(name => /^questions-.*\.json$/.test(name)).sort().reverse();
    for (const name of last) {
        const saved = await readFile(path.join(folder, name), "utf8").then(JSON.parse).catch(() => undefined);
        if (saved?.review !== REVIEW_FORMAT) continue;
        const rows = saved.rows.filter(row => !row.error);
        return ids.every(id => rows.some(row => row.id === id)) ? undefined : { file: path.join(folder, name), rows };
    }
    return undefined;
}
async function rateInTerminal(file) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    // Closing the input stops the marking; what is marked is saved.
    const closed = new Promise(resolve => terminal.once("close", () => resolve("q")));
    try { await rate(file, text => Promise.race([terminal.question(text).catch(() => "q"), closed])); } finally { terminal.close(); }
    console.log(`\nMarks are saved in ${file}\nMark the rest later with: npm run questions -- --rate`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values: options } = parseArgs({ options: { case: { type: "string", multiple: true }, compare: { type: "boolean" }, known: { type: "boolean" }, changes: { type: "boolean" }, review: { type: "boolean" }, continue: { type: "boolean" }, rate: { type: "boolean" }, list: { type: "boolean" }, verbose: { type: "boolean" } } });
    const all = [...REVIEW_CASES, ...LOGIC_CASES.filter(item => !REVIEW_CASES.includes(item)), ...QUESTION_CASES, ...LOOKED_INTO, ...SEEN_LOGIC_CASES, ...SEEN_CASES, ...CASES];
    const results = fileURLToPath(new URL("./results/", import.meta.url));
    if (options.rate) {
        const last = (await readdir(results).catch(() => [])).filter(name => /^questions-.*\.json$/.test(name)).sort().pop();
        if (!last) { console.error("There is no run to mark yet. Start one with: npm run questions -- --review"); process.exit(1); }
        await rateInTerminal(path.join(results, last));
        process.exit();
    }
    if (options.list) { for (const item of all) console.log(`${item.id.padEnd(30)}${item.at.join("#")}`); process.exit(); }
    const wanted = options.case ?? (options.known ? KNOWN : (options.review || options.continue ? REVIEW_CASES : options.changes ? QUESTION_CASES : LOGIC_CASES).map(item => item.id)), cases = all.filter(item => wanted.includes(item.id));
    if (!cases.length) throw new Error("No case matches. Use --list to see them.");
    process.env.OLLAMA_MODEL ??= "qwen2.5-coder:14b";
    const model = process.env.OLLAMA_MODEL;
    const installed = await fetch("http://127.0.0.1:11434/api/tags").then(reply => reply.json()).catch(() => undefined);
    if (!installed) { console.error("Ollama is not running on this computer. Start it and try again."); process.exit(1); }
    if (!installed.models?.some(entry => entry.name === model || entry.name === model + ":latest")) { console.error(`Ollama does not have ${model}. Install it with: ollama pull ${model}`); process.exit(1); }
    const { OllamaProvider } = await import("../dist/ai/providers/OllamaProvider.js");
    const ollama = new OllamaProvider(), print = console.log, replies = [];
    // A call that failed is saved too, with the time it took and the reason, otherwise nobody can see afterwards what went wrong.
    const calls = [], provider = { generate: async (prompt, ...rest) => {
        const started = Date.now(), call = { task: prompt.split("\n")[0].slice(0, 120), promptLength: prompt.length };
        calls.push(call);
        try { const reply = await ollama.generate(prompt, ...rest); replies.push(structuredClone(reply)); return reply; }
        catch (error) { call.failed = error instanceof Error ? error.message : String(error); if (error?.partial !== undefined) call.partial = error.partial; throw error; }
        finally { call.seconds = Math.round((Date.now() - started) / 1000); }
    } };

    // An interrupted review goes on in its own file. What failed is tried again, what is marked stays.
    await mkdir(results, { recursive: true });
    const stopped = options.continue ? await unfinished(results, cases.map(item => item.id)) : undefined;
    if (options.continue && !stopped) { console.error("There is no interrupted review to continue. Start one with: npm run questions -- --review"); process.exit(1); }
    const rows = stopped?.rows ?? [], left = cases.filter(item => !rows.some(row => row.id === item.id));
    if (stopped) print(`Going on with ${path.basename(stopped.file)}: ${rows.length} of ${cases.length} files are done.`);
    print(`Parsing ${left.length} case${left.length === 1 ? "" : "s"}...`);
    const prepared = await prepare(left), modes = options.compare ? [false, true] : [true];
    const file = stopped?.file ?? path.join(results, "questions-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
    const review = !options.compare && !options.case && Boolean(options.review || options.continue);
    print(`Model: ${model}. Usually two to ten model calls per case. Stop with Ctrl+C at any time; finished cases are saved.`);
    for (const entry of prepared) for (const probe of modes) {
        const started = Date.now(), steps = [], facts = [], refused = [], left = [], open = new Map(), warn = console.warn;
        replies.length = calls.length = 0;
        // Everything the services log goes to the file only, except why a question was refused.
        if (!options.verbose) console.log = (...text) => { const line = text.join(" "); if (/question rejected/.test(line)) refused.push(line); else if (/^DevRecall: [^\n]*(?:left out|tried again)/.test(line)) left.push(line.replace(/^DevRecall: /, "")); };
        console.warn = (...text) => { left.push(text.join(" ").replace(/^DevRecall: /, "")); if (options.verbose) warn(...text); };
        let found = { questions: [] }, error;
        try { found = await discover(entry, provider, { probe, checked: true, onFacts: found => { facts.push(...found); }, onStep: step => steps.push(step), onOpen: (symbol, decisions) => open.set(symbol, decisions.map(topicOf)) }); } catch (problem) { error = String(problem); } finally { console.log = print; console.warn = warn; }
        const written = steps.filter(step => step.code), row = { id: entry.item.id, probe, about: entry.item.about ?? "", code: shownCode(entry), ...(error ? { questions: 0, precise: 0, withCase: 0, error } : score(found.method, found.questions)),
            functions: written.length, working: written.filter(step => !/^(?:Failed|Found nothing)/.test(step.outcome)).length, seconds: Math.round((Date.now() - started) / 1000), found: found.questions, facts, steps, refused, left, open: [...open.values()].flat(), calls: calls.map(call => ({ ...call })), replies: [...replies] };
        rows.push(row);
        await writeFile(file, JSON.stringify({ model, ...(review ? { review: REVIEW_FORMAT } : {}), rows }, null, 2));
        print(`\n=== ${entry.item.id}${options.compare ? probe ? " (new)" : " (before)" : ""}: ${row.questions} question(s), ${row.seconds}s${error ? "  FAILED: " + error : ""}`);
        for (const step of steps.filter(step => !step.code && /changed since/.test(step.question))) print("  changed: " + step.outcome.split("\n")[0]);
        if (facts.length) print("  recorded without asking:\n" + facts.map(fact => `     - ${fact.requirement}\n         in the code: ${fact.check.evidence.map(item => item.code).join(" | ")}`).join("\n"));
        for (const step of steps.filter(step => /decisions does its logic/.test(step.question))) print("  logic: " + step.outcome);
        const topics = found.questions.find(({ detection }) => detection.evidence.change)?.detection.evidence.change.topics ?? [];
        if (topics.length && !found.questions.some(({ question }) => question.options.some(option => option.check))) print(`  decisions in this code:\n${topics.map(topic => `     - ${topic}${row.open.includes(topic) ? " (still open, not asked in this run)" : ""}`).join("\n")}`);
        for (const step of written) print(`  function: ${step.question}\n     ${step.outcome.replace(/\s+/g, " ").slice(0, 260)}`);
        for (const { question, detection } of found.questions) {
            print((detection.evidence.writtenBy ? "  Q (written by DevRecall): " : "  Q: ") + question.question);
            if (detection.evidence.earlier) print("     about the earlier decision: " + detection.evidence.earlier.text);
            if (detection.evidence.example) print(`     case: with ${detection.evidence.example.inputs} the method ${detection.evidence.example.result}`);
            print("     why: " + question.explanation);
            if (detection.evidence.moment) print("     moment: " + detection.evidence.moment);
            for (const place of detection.evidence.change?.places ?? []) print("     in the code: " + place.trim());
            for (const option of question.options) print(`     - ${option.label}${option.version ? ` (keeps the ${option.version} behavior)` : ""}${option.requirement ? "\n       saves: " + option.requirement : ""}${option.check ? `\n       later code is checked for: ${option.check.looksFor}\n       today: ${option.check.today} (${option.check.why})` : ""}`);
            if (question.options.some(option => option.check)) print("     - None of these");
        }
        if (!error && !refused.length && !found.questions.length) print("  the model returned no question");
        for (const text of refused) print("  refused: " + text.replace(/^.*?rejected ?/, ""));
        for (const text of left) print("  " + text);
        for (const call of calls.filter(call => call.failed)) print(`  a model call failed after ${call.seconds}s: ${call.failed}`);
    }
    for (const probe of modes) {
        const own = rows.filter(row => row.probe === probe), sum = key => own.reduce((total, row) => total + row[key], 0);
        const worded = own.flatMap(row => row.found).filter(q => !q.detection?.evidence.writtenBy).length;
        print(`\n${options.compare ? probe ? "new: " : "before: " : ""}${sum("questions")} questions for ${own.length} methods, ${worded} in the words of the model${options.review ? "" : `, ${sum("precise")} name a concrete detail of the code in the question and in every answer`}, ` +
            `${sum("withCase")} about a computed case.${probe ? ` Generated functions: ${sum("working")} of ${sum("functions")} gave a result.` : ""}`);
    }
    print(`\nQuestions, generated code and model replies: ${file}`);
    if ((options.review || options.continue) && process.stdin.isTTY) await rateInTerminal(file);
}
