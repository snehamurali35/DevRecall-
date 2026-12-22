import { Worker } from "node:worker_threads";

/**
 * Runs model-written analysis code in a separate JavaScript engine compiled to WebAssembly.
 * The code sees only a JSON copy of analyzer facts. No host function, module loader, file,
 * network, process or timer exists inside, and memory, stack and time are bounded.
 */
export interface AnalysisResult { answer: string; findings: string[] }
export type SandboxOutcome = { ok: true; result: AnalysisResult } | { ok: false; error: string };

export const MAX_CODE = 4000;
const KILL_AFTER_MS = 3000;
const MAX_FINDINGS = 8;
const MAX_FINDING = 160;
const MAX_ANSWER = 240;

/** The contract given to the model. Keep in step with PRELUDE in AnalysisWorker and AnalysisData. */
export const ANALYSIS_GUIDE = `Write plain JavaScript: function analyze(data, params) { ...; return {answer: "one sentence", findings: ["Class#method: detail", ...]}; }
data.before / data.after: the changed method, {symbol, name, calls:["payments.refund"], facts:[text], tree}. data.before or a tree can be null when unknown.
data.methods: methods across the project, [{file, symbol, owner, name, annotations, calls, returnType, tree, reads, writes}]; tree is null for interface methods; reads and writes list properties such as "demo.Order#status".
data.delta: [text] describing the change. params: {name: string} values you supply; use params instead of hard-coding names so the function can be reused. Every params.x used in the code must also be listed in params with a value. Names are camelCase: params.methodName, never params.method-name.
A tree node is {type, text, children, parent}. type is a JavaParser class: BlockStmt, IfStmt (children: condition, then, else), ReturnStmt, ThrowStmt, TryStmt, ForEachStmt, MethodCallExpr, AssignExpr (children: target, value), BinaryExpr, UnaryExpr, NameExpr, SimpleName, BooleanLiteralExpr.
Helpers: nodes(tree, "IfStmt") all nodes of a type, calls(tree) -> [{name, target, args, node}], calls(tree, "order.save") only those calls, names(node) identifiers inside, code(node) short text.
String and number values are not available. There is no file, network, import, require or console.
findings must name the methods or conditions found in data; return findings: [] when nothing was found.
Complete example of one question:
{"question":"What do the methods that read the status return?","check":"code","call":"none","assume":[],"name":"property-readers","params":[{"name":"property","value":"demo.Order#status"}],"code":"function analyze(data, params) {\\n  const readers = data.methods.filter(m => m.reads.includes(params.property));\\n  return {answer: 'Methods reading ' + params.property, findings: readers.map(m => m.owner + '#' + m.name + ': ' + nodes(m.tree, 'ReturnStmt').map(r => code(r.children[0])).join('; '))};\\n}"}`;

export const parameterName = (name: string) => name.trim().replace(/[-\s]+(\w)/g, (_, letter: string) => letter.toUpperCase());

/** Parameters are strings, so `params.method-name` can only have meant a name, never a subtraction. */
export function normalizeCode(source: string): string {
    return source.replace(/\bparams\.([A-Za-z_]\w*(?:-[A-Za-z_]\w*)+)/g, (_, name: string) => "params." + parameterName(name))
        .replace(/\bparams\[\s*(["'])([A-Za-z_][\w-]*)\1\s*\]/g, (_, _quote: string, name: string) => "params." + parameterName(name));
}

/** Says what to change, not only what broke: the same model has to correct it. */
function explain(error: string): string {
    if (/^ReferenceError/.test(error)) return error + ". Only data, params, nodes, calls, names, code and standard JavaScript exist.";
    if (/^TypeError/.test(error)) return error + ". data.before and any tree can be null, and only the documented fields exist.";
    if (/^SyntaxError/.test(error)) return error + ". Send one complete plain JavaScript function named analyze.";
    return error;
}

const clean = (text: string, limit: number) => text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, limit);

let workerFile: string | URL | undefined;
/** Bundled hosts must say where the worker script was emitted; Node finds it beside this file. */
export function setAnalysisWorker(file: string): void { workerFile = file; }

/**
 * The engine runs in its own thread so that code stuck inside a built-in, which the engine's own
 * time limit cannot interrupt, is still stopped and never blocks the editor.
 */
function runInWorker(source: string, input: string): Promise<{ text?: unknown; error?: string }> {
    return new Promise(resolve => {
        const worker = new Worker(workerFile ?? new URL("./AnalysisWorker.js", import.meta.url), {
            workerData: { source, input }, env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 128 } });
        const finish = (outcome: { text?: unknown; error?: string }) => {
            clearTimeout(timer);
            resolve(outcome);
            void worker.terminate();
        };
        const timer = setTimeout(() => finish({ error: "Stopped after " + KILL_AFTER_MS + " ms." }), KILL_AFTER_MS);
        worker.once("message", finish);
        worker.once("error", error => finish({ error: "Sandbox failed: " + String(error) }));
        worker.once("exit", () => finish({ error: "Sandbox stopped without a result." }));
    });
}

export async function runAnalysis(source: string, data: unknown, params: Record<string, string>): Promise<SandboxOutcome> {
    if (!source.trim() || source.length > MAX_CODE) return { ok: false, error: "Code is empty or longer than " + MAX_CODE + " characters." };
    if (!/\banalyze\b/.test(source)) return { ok: false, error: "Code must define function analyze(data, params)." };
    let out: Partial<AnalysisResult> | undefined;
    try {
        const { text, error } = await runInWorker(source, JSON.stringify({ data, params }));
        if (error !== undefined) return { ok: false, error: clean(error, 200) };
        out = typeof text === "string" && text.length <= 200_000 ? JSON.parse(text) as Partial<AnalysisResult> : undefined;
    } catch (error) {
        return { ok: false, error: clean(String(error), 200) };
    }
    if (typeof out?.answer !== "string" || !out.answer.trim() || !Array.isArray(out.findings) ||
        out.findings.some(finding => typeof finding !== "string")) {
        return { ok: false, error: "analyze must return {answer: string, findings: string[]}." };
    }
    return { ok: true, result: { answer: clean(out.answer, MAX_ANSWER),
        findings: [...new Set(out.findings.map(f => clean(f, MAX_FINDING)).filter(Boolean))].slice(0, MAX_FINDINGS) } };
}

/** The same input with every code fact removed. A result that survives this did not come from the code. */
export function blankData(data: AnalysisData): AnalysisData {
    return { ...data, before: null, after: { symbol: "", name: "", calls: [], facts: [], shape: ["BlockStmt"] }, delta: [], methods: [] };
}

export interface AnalysisMethod { symbol: string; name: string; calls: string[]; facts: string[]; shape: string[] | null }
export interface ProjectMethod {
    file: string; symbol: string; owner: string; name: string; annotations: string[]; calls: string[]; returnType: string; shape: string[] | null;
    /** Candidate properties such as "demo.Membership#active", from the analyzer's data-access facts. */
    reads?: string[]; writes?: string[];
}
export interface AnalysisData {
    requirement: string;
    before: AnalysisMethod | null;
    after: AnalysisMethod;
    delta: string[];
    methods: ProjectMethod[];
    /** True when the project was larger than the bounds below. */
    truncated: boolean;
}

export type GroundedOutcome = { kind: "found" | "nothing"; result: AnalysisResult } | { kind: "error"; error: string };

/** Runs the analysis, then again on blank input, so a hard-coded answer is never treated as evidence. */
export async function runGrounded(source: string, data: AnalysisData, params: Record<string, string>): Promise<GroundedOutcome> {
    const missing = [...new Set([...source.matchAll(/\bparams\.([A-Za-z_]\w*)/g)].map(match => match[1]))].filter(name => !Object.hasOwn(params, name));
    if (missing.length) {
        return { kind: "error", error: `The code uses params.${missing.join(", params.")} but params gave no value. ` +
            `Add {"name":"${missing[0]}","value":"..."} to params, taking the value from the input.` };
    }
    const actual = await runAnalysis(source, data, params);
    if (!actual.ok) return { kind: "error", error: explain(actual.error) };
    if (!actual.result.findings.length) return { kind: "nothing", result: actual.result };
    const blank = await runAnalysis(source, blankData(data), params);
    const invented = blank.ok ? new Set(blank.result.findings) : new Set<string>();
    if (actual.result.findings.some(finding => invented.has(finding))) {
        return { kind: "error", error: "The findings are the same without any code to analyze, so they do not come from data." };
    }
    return { kind: "found", result: actual.result };
}
