#!/usr/bin/env node
/** npm run eval -- [--quick] [--set tune|held-out|changed-value|needs-code] [--case id] [--write-code] [--compare] [--repeat n] [--list] [--check] [--verbose] */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CASES } from "./cases.mjs";
import { compareRuns, plan, prepare, runCase, summarize } from "./evaluate.mjs";

const { values: options } = parseArgs({ options: { quick: { type: "boolean" }, set: { type: "string" }, case: { type: "string", multiple: true },
    "write-code": { type: "boolean" }, compare: { type: "boolean" }, repeat: { type: "string", default: "1" }, list: { type: "boolean" }, check: { type: "boolean" }, verbose: { type: "boolean" } } });
const QUICK = ["discount-before-tax", "discount-named-steps", "withdrawal-limit-skipped", "paging-key-dropped", "refund-both-updated"];
const repeat = Number(options.repeat);
if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat needs a whole number of 1 or more.");
if (options.compare && !options.set && !options.case && !options.quick) options.set = "needs-code";
const cases = CASES.filter(item => (!options.set || item.set === options.set) && (!options.case || options.case.includes(item.id)) && (!options.quick || QUICK.includes(item.id)));
if (!cases.length) throw new Error("No case matches. Use --list to see them.");
if (options.list) {
    for (const item of cases) console.log(`${item.set.padEnd(14)}${item.id.padEnd(30)}${item.kind.padEnd(16)}expects ${item.expect}`);
    process.exit();
}

console.log(`Parsing ${cases.length} case${cases.length === 1 ? "" : "s"}...`);
const prepared = await prepare(cases);
if (options.check) {
    // No model: each change must reach a review, and a "conflict" whose versions behave the same has a wrong expected answer.
    const { FollowUpInvestigator } = await import("../dist/semantic/FollowUpInvestigation.js");
    for (const entry of prepared) {
        const { jobs, index } = plan(entry), same = jobs.length > 0 && (await new FollowUpInvestigator({}, { index }).compare(jobs[0])).equivalent;
        console.log(`${entry.item.id.padEnd(30)}${jobs.length} review(s)${same && entry.item.expect === "conflict" ? "   WRONG EXPECTATION: both versions behave the same" : ""}`);
    }
    process.exit();
}

process.env.OLLAMA_MODEL ??= "qwen2.5-coder:14b";
const model = process.env.OLLAMA_MODEL;
const installed = await fetch("http://127.0.0.1:11434/api/tags").then(reply => reply.json()).catch(() => undefined);
if (!installed) { console.error("Ollama is not running on this computer. Start it and try again."); process.exit(1); }
if (!installed.models?.some(entry => entry.name === model || entry.name === model + ":latest")) {
    console.error(`Ollama does not have ${model}. Install it with: ollama pull ${model}`);
    process.exit(1);
}
const { OllamaProvider } = await import("../dist/ai/providers/OllamaProvider.js");
const ollama = new OllamaProvider(), print = console.log;
const provider = { generate: async (...args) => {
    // The provider reports every request; the table is easier to read without that.
    if (!options.verbose) console.log = () => {};
    try { return await ollama.generate(...args); } finally { console.log = print; }
} };

const folder = fileURLToPath(new URL("./results/", import.meta.url));
await mkdir(folder, { recursive: true });
const file = path.join(folder, new Date().toISOString().replace(/[:.]/g, "-") + ".json");
const rows = [];
const modes = options.compare ? ["without", "with"] : ["with"];
const save = () => writeFile(file, JSON.stringify({ model, writeCode: Boolean(options["write-code"]), rows }, null, 2));
print(`Model: ${model}. One to four model calls per case. Stop with Ctrl+C at any time; finished cases are saved.\n`);
for (let round = 1; round <= repeat; round++) {
    for (const [i, entry] of prepared.entries()) {
        for (const mode of modes) {
            const started = Date.now();
            process.stdout.write(`${String(i + 1).padStart(2)}/${prepared.length} ${entry.item.id.padEnd(26)}${options.compare ? (mode + " code").padEnd(14) : ""}`);
            let row;
            try {
                row = await runCase(entry, provider, { writeCode: mode === "with" && options["write-code"], withoutCode: mode === "without", onStep: step => {
                    if (options.verbose) print(`\n[${step.origin}] ${step.question}\n${step.check?.code ?? ""}\n  ${step.outcome}`);
                } });
            } catch (error) {
                row = { ...entry.item, files: undefined, edits: undefined, status: "FAILED", verdict: "no answer", generatedCode: "none", functions: 0, working: 0, calls: 0, explanation: String(error) };
            }
            rows.push({ ...row, mode, round, seconds: Math.round((Date.now() - started) / 1000) });
            await save();
            print(`expected ${row.expect.padEnd(12)} got ${row.status.padEnd(21)} ${row.verdict.padEnd(23)} code: ${row.generatedCode.padEnd(16)} ${rows.at(-1).seconds}s`);
            // Only the verdict is scored. A right verdict can come with a wrong reason, so show both.
            if (row.expect === "conflict" || /FALSE|no answer/.test(row.verdict)) {
                print(`      says:     ${row.explanation}`);
                if (row.change) print(`      computed: ${row.change}`);
            }
        }
    }
}
for (const mode of modes) {
    const own = rows.filter(row => row.mode === mode);
    print("\n" + (options.compare ? mode + " generated code — " : "") + summarize(own).join("\n"));
}
if (options.compare) print("\n" + compareRuns(rows.filter(row => row.mode === "without"), rows.filter(row => row.mode === "with")).join("\n"));
print(`\nQuestions, generated code and evidence of every case: ${file}`);
