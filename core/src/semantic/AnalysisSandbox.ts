import { Worker } from "node:worker_threads";

/**
 * Runs model-written analysis code in a separate JavaScript engine compiled to WebAssembly.
 * The code sees only a JSON copy of analyzer facts. No host function, module loader, file,
 * network, process or timer exists inside, and memory, stack and time are bounded.
 */
export interface AnalysisResult { answer: string; findings: string[] }
/** Inputs on which the analysis ran both versions to a result, and on how many of them the versions differed. */
export interface TestedInputs { inputs: number; different: number; examples?: TestedExample[] }
/** What the interpreter itself returned for one input, not what the analysis says about it. */
export interface TestedExample { inputs: [string, string][]; before: TestedRun; after: TestedRun }
interface TestedRun { returned: string; threw: string | null; calls: string[] }
export type SandboxOutcome = { ok: true; result: AnalysisResult; tests: TestedInputs } | { ok: false; error: string };

export const MAX_CODE = 4000;
const TIME_LIMIT_MS = 500;
/** 150 runs of both versions take about 0.3 s, but a computer busy with a local model is several times slower. */
const COMPARISON_LIMIT_MS = 6000;
/** Covers starting the thread, on top of the time limit inside it. */
const STARTUP_MS = 2500;
const MAX_FINDINGS = 8;
const MAX_FINDING = 160;
const MAX_ANSWER = 240;

/** The contract given to the model. Keep in step with PRELUDE in AnalysisWorker and AnalysisData. */
export const ANALYSIS_GUIDE = `Write plain JavaScript: function analyze(data, params) { ...; return {answer: "one sentence", findings: ["Class#method: detail", ...]}; }
data.before / data.after: the changed method, {symbol, name, calls:["payments.refund"], facts:[text], constants, tree}. data.before or a tree can be null when unknown.
There is no data.changedMethod: use data.after for the current version of the changed method.
data.methods: methods across the project, [{file, symbol, owner, name, annotations, calls:["payments.refund"], returnType, tree, reads, writes}]; calls are strings such as "payments.refund", never "Class#method", and use calls(m.tree) for objects; tree is null for interface methods; reads and writes list properties such as "demo.Order#status".
data.delta: [text] describing the change. params: {name: string} values you supply; use params instead of hard-coding names so the function can be reused. Every params.x used in the code must also be listed in params with a value. Names are camelCase: params.methodName, never params.method-name. A value such as "100" arrives as the number 100.
A tree node is {type, text, children, parent}. children is an array: the condition of an IfStmt is n.children[0], never n.children.condition. A node does not know its method, so build "Class#method" from m. type is a JavaParser class: BlockStmt, IfStmt (children: condition, then, else), ReturnStmt, ThrowStmt, TryStmt, ForEachStmt, MethodCallExpr, AssignExpr (children: target, value), BinaryExpr, UnaryExpr, NameExpr, SimpleName, BooleanLiteralExpr.
Helpers: nodes(tree, "IfStmt") all nodes of a type, calls(tree) -> [{name, target, args, node}], calls(tree, "order.save") only those calls, names(node) identifiers inside such as "getStatus" (never "demo.Order#status"), code(node) short text.
When the requirement is about two methods together (what one adds the other removes, parts that make a total, a status one writes and another reads), find the other method in data.methods and run() or inspect it too. relatedMethods in the input lists likely ones.
run(method, values) executes a method (data.before, data.after or an entry of data.methods) on example values and returns {returned, threw, calls:["order.setStatus(Status.PAID)"], undecided}. values maps parameters, constants and getters to values: {"amount": 100, "MAX_AMOUNT": 500, "order.isPaid()": false, "order.getStatus()": "Status.NEW"}. undecided names a value you still have to give.
Numbers and texts appear in the tree with their value: code(n) gives total > 100 or role.equals("ADMIN"); <literal> is a hidden value. run() already uses them, and the constants in data.before.constants and data.after.constants such as {MAX_AMOUNT: "500"}. There is no file, network, import, require or console.
Test a limit at the limit itself, just beside it, and between the old and the new value.
Method and class names are single identifiers: a phrase such as "refund job" matches the class RefundJob (m.owner), never m.name.
findings must name the methods or conditions found in data; return findings: [] when nothing was found, or when every tested input obeyed the rule. A test only counts if it runs both data.before and data.after on inputs where they differ.
Complete example of one question:
{"question":"Which conditions depend on the status?","check":"code","call":"none","assume":[],"name":"property-conditions","params":[{"name":"property","value":"demo.Order#status"}],"code":"function analyze(data, params) {\\n  const readers = data.methods.filter(m => m.reads.includes(params.property));\\n  return {answer: 'Conditions in methods reading ' + params.property, findings: readers.flatMap(m => nodes(m.tree, 'IfStmt').map(n => m.owner + '#' + m.name + ': if ' + code(n.children[0])))};\\n}"}
Example code that TESTS a rule, here "the fee is never negative", on both versions:
function analyze(data, params) {
  const findings = [];
  for (const amount of [0, 10, 500]) for (const credit of [0, 50]) {
    const old = run(data.before, {amount, credit}), now = run(data.after, {amount, credit});
    if (now.undecided) continue;
    if (now.returned < 0 && !(old.returned < 0)) findings.push(data.after.name + ': amount ' + amount + ', credit ' + credit + ' gave ' + old.returned + ', now gives ' + now.returned);
  }
  return {answer: 'Inputs where the old version obeyed the rule and the new one breaks it', findings};
}`;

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
function runInWorker(source: string, input: string, timeLimit = TIME_LIMIT_MS): Promise<{ text?: unknown; error?: string }> {
    return new Promise(resolve => {
        const worker = new Worker(workerFile ?? new URL("./AnalysisWorker.js", import.meta.url), {
            workerData: { source, input, timeLimit }, env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 128 } });
        const finish = (outcome: { text?: unknown; error?: string }) => {
            clearTimeout(timer);
            resolve(outcome);
            void worker.terminate();
        };
        const timer = setTimeout(() => finish({ error: "Stopped after " + (timeLimit + STARTUP_MS) + " ms." }), timeLimit + STARTUP_MS);
        worker.once("message", finish);
        worker.once("error", error => finish({ error: "Sandbox failed: " + String(error) }));
        worker.once("exit", () => finish({ error: "Sandbox stopped without a result." }));
    });
}

export async function runAnalysis(source: string, data: unknown, params: Record<string, string>): Promise<SandboxOutcome> {
    if (!source.trim() || source.length > MAX_CODE) return { ok: false, error: "Code is empty or longer than " + MAX_CODE + " characters." };
    if (!/\banalyze\b/.test(source)) return { ok: false, error: "Code must define function analyze(data, params)." };
    let out: Partial<AnalysisResult> & { tests?: TestedInputs } | undefined;
    try {
        const { text, error } = await runInWorker(source, JSON.stringify({ data, params }));
        if (error !== undefined) return { ok: false, error: clean(error, 200) };
        out = typeof text === "string" && text.length <= 200_000 ? JSON.parse(text) as Partial<AnalysisResult> & { tests?: TestedInputs } : undefined;
    } catch (error) {
        return { ok: false, error: clean(String(error), 200) };
    }
    if (typeof out?.answer !== "string" || !out.answer.trim() || !Array.isArray(out.findings) ||
        out.findings.some(finding => typeof finding !== "string")) {
        return { ok: false, error: "analyze must return {answer: string, findings: string[]}." };
    }
    return { ok: true, tests: out.tests ?? { inputs: 0, different: 0 }, result: { answer: clean(out.answer, MAX_ANSWER),
        findings: [...new Set(out.findings.map(f => clean(f, MAX_FINDING)).filter(Boolean))].slice(0, MAX_FINDINGS) } };
}

/** The same input with every code fact removed. A result that survives this did not come from the code. */
export function blankData(data: AnalysisData): AnalysisData {
    return { ...data, before: null, after: { symbol: "", name: "", calls: [], facts: [], shape: ["BlockStmt"] }, delta: [], methods: [] };
}

export interface AnalysisMethod { symbol: string; name: string; calls: string[]; facts: string[]; shape: string[] | null; constants?: Record<string, string> }
export interface ProjectMethod {
    file: string; symbol: string; owner: string; name: string; annotations: string[]; calls: string[]; returnType: string; shape: string[] | null;
    /** Candidate properties such as "demo.Membership#active", from the analyzer's data-access facts. */
    reads?: string[]; writes?: string[];
    /** Lets the method runner follow a call into this method. */
    parameters?: string[];
    constants?: Record<string, string>;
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

/** How the two versions behaved on the same example inputs. */
export interface VersionComparison {
    same: number; changed: number; expression: number; undecided: number;
    /** Integer division or a cast was involved, whose exact result the tree does not show. */
    imprecise: boolean;
    /** The outcome depended on a number whose value is hidden. */
    hidden: boolean;
    inputs: Record<string, string>;
    reason: string | null;
    example: { before: string; after: string; inputs: string[]; resultChanged: boolean; callsChanged: boolean } | null;
}
const COMPARISON_ROUNDS = 150;

/** Undefined when a version is unknown or the trees cannot be interpreted at all. */
export async function compareVersions(data: AnalysisData, onError: (error: string) => void = () => {}): Promise<VersionComparison | undefined> {
    if (!data.before?.shape || !data.after.shape) return undefined;
    const source = `function analyze(data) { return {answer: JSON.stringify(__compareVersions(data.before, data.after, ${COMPARISON_ROUNDS})), findings: []}; }`;
    try {
        const { text, error } = await runInWorker(source, JSON.stringify({ data, params: {} }), COMPARISON_LIMIT_MS);
        // Without this the review silently loses its strongest evidence.
        if (error !== undefined) onError(error);
        return typeof text === "string" ? JSON.parse((JSON.parse(text) as { answer: string }).answer) as VersionComparison : undefined;
    } catch (error) { onError(String(error)); return undefined; }
}

export type GroundedOutcome = { kind: "found" | "nothing"; result: AnalysisResult; tests: TestedInputs } | { kind: "error"; error: string };

/** Runs the analysis, then again on blank input, so a hard-coded answer is never treated as evidence. */
export async function runGrounded(source: string, data: AnalysisData, params: Record<string, string>): Promise<GroundedOutcome> {
    const missing = [...new Set([...source.matchAll(/\bparams\.([A-Za-z_]\w*)/g)].map(match => match[1]))].filter(name => !Object.hasOwn(params, name));
    if (missing.length) {
        return { kind: "error", error: `The code uses params.${missing.join(", params.")} but params gave no value. ` +
            `Add {"name":"${missing[0]}","value":"..."} to params, taking the value from the input.` };
    }
    const actual = await runAnalysis(source, data, params);
    if (!actual.ok) return { kind: "error", error: explain(actual.error) };
    if (!actual.result.findings.length) return { kind: "nothing", result: actual.result, tests: actual.tests };
    const blank = await runAnalysis(source, blankData(data), params);
    const invented = blank.ok ? new Set(blank.result.findings) : new Set<string>();
    if (actual.result.findings.some(finding => invented.has(finding))) {
        return { kind: "error", error: "The findings are the same without any code to analyze, so they do not come from data." };
    }
    return { kind: "found", result: actual.result, tests: actual.tests };
}
