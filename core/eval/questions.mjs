#!/usr/bin/env node
/** npm run questions -- [--case id] [--changes] [--known] [--compare] [--list] [--verbose]. Shows the questions discovery asks about the logic of a saved file. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AgenticDiscoveryService, DependencyIndex } from "../dist/api.js";
import { unspecific } from "../dist/discovery/SpecificQuestions.js";
import { CASES } from "./cases.mjs";
import { LOGIC_CASES, QUESTION_CASES, SEEN_CASES, SEEN_LOGIC_CASES } from "./question-cases.mjs";
import { plan, prepare } from "./evaluate.mjs";

/** Used while improving the questions, so they no longer show how it does on something new. */
const KNOWN = ["senior-exact-age", "expense-skips-manager", "charge-before-reserving", "heavy-order-pays", "stock-release-forgotten", ...[...SEEN_CASES, ...SEEN_LOGIC_CASES].map(item => item.id)];

/** Discovery for one case, as after a save in the editor. With `probe` the decision of the case is known too, and verification has reported the conflicts it should. */
export async function discover(prepared, provider, { probe = true, onStep = () => {}, decided = [] } = {}) {
    const { item, root, old, now } = prepared, { decision } = item.undecided ? {} : plan(prepared);
    const source = now.find(entry => entry.filePath === path.join(root, item.at[0] + ".java"));
    const method = source.methods.find(entry => entry.methodName === item.at[1]);
    const output = { analysis: { detections: [], deploymentContext: null, sourceFacts: item.undecided ? source : { ...source, methods: [method] } }, memory: { schemaVersion: 1, decisions: probe && !item.undecided ? [decision] : decided }, verificationResults: [] };
    const service = new AgenticDiscoveryService(provider, { index: new DependencyIndex(root, now), isFresh: async () => true,
        ...(probe ? { probe: { before: old.find(entry => entry.filePath === source.filePath), conflicting: new Set(item.expect === "conflict" && !item.undecided ? [decision.id] : []), isCurrent: async () => true, onStep } } : {}) });
    return { method, questions: await service.generate(output, root, [], [], 3) };
}

/** The same test for both ways of asking. Before, the label of the answer was what got saved. */
export function score(method, questions) {
    const precise = questions.filter(({ question, detection }) => !unspecific(question.question, question.options.filter(option => !option.keepsEarlier).map(option => ({ ...option, requirement: option.requirement ?? option.label })),
        [...detection.evidence.citations, question.question, question.explanation], detection.evidence.citations, method));
    return { questions: questions.length, precise: precise.length, withCase: questions.filter(q => q.detection.evidence.example).length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values: options } = parseArgs({ options: { case: { type: "string", multiple: true }, compare: { type: "boolean" }, known: { type: "boolean" }, changes: { type: "boolean" }, list: { type: "boolean" }, verbose: { type: "boolean" } } });
    const all = [...LOGIC_CASES, ...QUESTION_CASES, ...SEEN_LOGIC_CASES, ...SEEN_CASES, ...CASES];
    if (options.list) { for (const item of all) console.log(`${item.id.padEnd(30)}${item.at.join("#")}`); process.exit(); }
    const wanted = options.case ?? (options.known ? KNOWN : (options.changes ? QUESTION_CASES : LOGIC_CASES).map(item => item.id)), cases = all.filter(item => wanted.includes(item.id));
    if (!cases.length) throw new Error("No case matches. Use --list to see them.");
    process.env.OLLAMA_MODEL ??= "qwen2.5-coder:14b";
    const model = process.env.OLLAMA_MODEL;
    const installed = await fetch("http://127.0.0.1:11434/api/tags").then(reply => reply.json()).catch(() => undefined);
    if (!installed) { console.error("Ollama is not running on this computer. Start it and try again."); process.exit(1); }
    if (!installed.models?.some(entry => entry.name === model || entry.name === model + ":latest")) { console.error(`Ollama does not have ${model}. Install it with: ollama pull ${model}`); process.exit(1); }
    const { OllamaProvider } = await import("../dist/ai/providers/OllamaProvider.js");
    const ollama = new OllamaProvider(), print = console.log, replies = [];
    const provider = { generate: async (...args) => { const reply = await ollama.generate(...args); replies.push(reply); return reply; } };

    print(`Parsing ${cases.length} case${cases.length === 1 ? "" : "s"}...`);
    const prepared = await prepare(cases), rows = [], modes = options.compare ? [false, true] : [true];
    const folder = fileURLToPath(new URL("./results/", import.meta.url)), file = path.join(folder, "questions-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
    await mkdir(folder, { recursive: true });
    print(`Model: ${model}. Three to ten model calls per case. Stop with Ctrl+C at any time; finished cases are saved.`);
    for (const entry of prepared) for (const probe of modes) {
        const started = Date.now(), steps = [], refused = [];
        replies.length = 0;
        // Everything the services log goes to the file only, except why a question was refused.
        if (!options.verbose) console.log = (...text) => { if (/question rejected/.test(String(text[0]))) refused.push(text.join(" ")); };
        let found = { questions: [] }, error;
        try { found = await discover(entry, provider, { probe, onStep: step => steps.push(step) }); } catch (problem) { error = String(problem); } finally { console.log = print; }
        const written = steps.filter(step => step.code), row = { id: entry.item.id, probe, ...(error ? { questions: 0, precise: 0, withCase: 0, error } : score(found.method, found.questions)),
            functions: written.length, working: written.filter(step => !/^(?:Failed|Found nothing)/.test(step.outcome)).length, seconds: Math.round((Date.now() - started) / 1000), found: found.questions, steps, refused, replies: [...replies] };
        rows.push(row);
        await writeFile(file, JSON.stringify({ model, rows }, null, 2));
        print(`\n=== ${entry.item.id}${options.compare ? probe ? " (new)" : " (before)" : ""}: ${row.questions} question(s), ${row.seconds}s${error ? "  FAILED: " + error : ""}`);
        for (const step of steps.filter(step => !step.code && /changed since/.test(step.question))) print("  changed: " + step.outcome.split("\n")[0]);
        for (const step of steps.filter(step => /decisions does the logic/.test(step.question))) print("  logic: " + step.outcome);
        for (const step of written) print(`  function: ${step.question}\n     ${step.outcome.replace(/\s+/g, " ").slice(0, 260)}`);
        for (const { question, detection } of found.questions) {
            print((detection.evidence.writtenBy ? "  Q (written by DevRecall): " : "  Q: ") + question.question);
            if (detection.evidence.earlier) print("     about the earlier decision: " + detection.evidence.earlier.text);
            if (detection.evidence.example) print(`     case: with ${detection.evidence.example.inputs} the method ${detection.evidence.example.result}`);
            print("     why: " + question.explanation);
            for (const option of question.options) print(`     - ${option.label}${option.version ? ` (keeps the ${option.version} behavior)` : ""}${option.requirement ? "\n       saves: " + option.requirement : ""}`);
        }
        if (!error && !refused.length && !found.questions.length) print("  the model returned no question");
        for (const text of refused) print("  refused: " + text.replace(/^.*?rejected ?/, ""));
    }
    for (const probe of modes) {
        const own = rows.filter(row => row.probe === probe), sum = key => own.reduce((total, row) => total + row[key], 0);
        const worded = own.flatMap(row => row.found).filter(q => !q.detection?.evidence.writtenBy).length;
        print(`\n${options.compare ? probe ? "new: " : "before: " : ""}${sum("questions")} questions for ${own.length} methods, ${worded} in the words of the model, ${sum("precise")} name a concrete detail of the code in the question and in every answer, ` +
            `${sum("withCase")} about a computed case.${probe ? ` Generated functions: ${sum("working")} of ${sum("functions")} gave a result.` : ""}`);
    }
    print(`\nQuestions, generated code and model replies: ${file}`);
}
