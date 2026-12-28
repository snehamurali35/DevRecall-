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
export const RULE_GUIDE = `Write what the requirement says must be true, as ONE JavaScript expression in code. DevRecall chooses the inputs, runs the recorded and the current version and reports whether the rule still holds.
In question, first say it in words: "When <these inputs>, <the method> must <do this>". The code says the same.
Do not write a function, choose inputs or compare versions yourself. A rule about some cases only is written condition ? demand : true, with no condition the requirement does not name. Use only these variables, never a parameter or getter by itself: write values["quantity"], not quantity. A constant of the class can be used by its name: MAX_AMOUNT.
values["name"]: the value before anything ran. result: what the changed method did, {returned, threw, calls:["order.setStatus(Status.PAID)"], state}. other: the same for the method named in then, which runs directly after the changed method on the state it left.
result.state["item.getStock()"] and other.state["item.getStock()"]: the value of a property afterwards. relatedMethods and example in the input show the exact names and one example outcome.
State the REQUIREMENT, never the old calculation: a rule that repeats the old formula fails for every change. When the requirement is about two methods together, set then to the other method and write what must be true of both; otherwise then is "none".
Examples: "a refund returns exactly what was charged" -> then "demo.Refunds#refund", code: other.state["account.getBalance()"] === values["account.getBalance()"]
"orders above 500 need approval" -> then "none", code: values.total <= 500 || result.calls.some(c => c.startsWith("approvals.request"))
"tax and net add up to the gross amount" -> then "demo.Tax#tax", code: result.returned + other.returned === values.gross`;

export const ANALYSIS_GUIDE = `Write plain JavaScript: function analyze(data, params) { ...; return {answer: "one sentence", findings: ["Class#method: detail", ...]}; }
data.before / data.after: the changed method, {symbol, name, calls:["payments.refund"], facts:[text], constants, tree}. data.before or a tree can be null when unknown.
There is no data.changedMethod: use data.after for the current version of the changed method.
data.methods: methods across the project, [{file, symbol, owner, name, annotations, calls:["payments.refund"], returnType, tree, reads, writes}]; calls are strings such as "payments.refund", never "Class#method", and use calls(m.tree) for objects; tree is null for interface methods; reads and writes list properties such as "demo.Order#status".
data.delta: [text] describing the change. params: {name: string} values you supply; use params instead of hard-coding names so the function can be reused. Every params.x used in the code must also be listed in params with a value. Names are camelCase: params.methodName, never params.method-name. A value such as "100" arrives as the number 100.
A tree node is {type, text, children, parent}. children is an array: the condition of an IfStmt is n.children[0], never n.children.condition. A node does not know its method, so build "Class#method" from m. type is a JavaParser class: BlockStmt, IfStmt (children: condition, then, else), ReturnStmt, ThrowStmt, TryStmt, ForEachStmt, MethodCallExpr, AssignExpr (children: target, value), BinaryExpr, UnaryExpr, NameExpr, SimpleName, BooleanLiteralExpr.
Helpers: nodes(tree, "IfStmt") all nodes of a type, calls(tree) -> [{name, target, args, node}], calls(tree, "order.save") only those calls, names(node) identifiers inside such as "getStatus" (never "demo.Order#status"), code(node) short text.
When the requirement is about two methods together (what one adds the other removes, parts that make a total, a status one writes and another reads), find the other method in data.methods and run() or inspect it too. relatedMethods in the input lists likely ones.
run(method, values) executes a method (data.before, data.after or an entry of data.methods) on example values and returns {returned, threw, calls:["order.setStatus(Status.PAID)"], state, undecided}; state["order.getStatus()"] is a property after the run. values maps parameters, constants and getters to values: {"amount": 100, "MAX_AMOUNT": 500, "order.isPaid()": false, "order.getStatus()": "Status.NEW"}. undecided names a value you still have to give.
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
    // "const calls = calls(tree)" hides the helper from its own first use.
    const shadowed = [...source.matchAll(/\b(?:const|let|var)\s+(nodes|calls|names|code|run)\s*=\s*\1\(/g)].map(match => match[1]);
    const renamed = shadowed.reduce((text, name) => text.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) =>
        i % 2 ? part : part.replace(new RegExp(`(?<![\\w.$])${name}\\b(?!\\s*[(:])`, "g"), name + "Found")).join(""), source);
    return renamed.replace(/\bparams\.([A-Za-z_]\w*(?:-[A-Za-z_]\w*)+)/g, (_, name: string) => "params." + parameterName(name))
        .replace(/\bparams\[\s*(["'])([A-Za-z_][\w-]*)\1\s*\]/g, (_, _quote: string, name: string) => "params." + parameterName(name));
}

/** Says what to change, not only what broke: the same model has to correct it. */
function explain(error: string, source: string): string {
    if (/^ReferenceError.*'(?:values|result|other)'/.test(error)) return error + '. values, result and other exist only in a rule. Send check = "rule" with one expression, or call run(data.before, {...}) and run(data.after, {...}) in the function.';
    if (/^ReferenceError/.test(error)) return error + ". Only data, params, nodes, calls, names, code and standard JavaScript exist.";
    if (/^TypeError/.test(error) && /\bparams\.\w+\.\w+\(/.test(source)) return error + ". params holds texts and numbers, not Java objects, so params.item.getStock() cannot work. " +
        'Run the real method instead: run(data.after, {"item.getStock()": 100, "quantity": 2}).';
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
    /** The versions behaved the same and no condition, limit or construct was left untried. */
    tried?: boolean;
    /** The only difference: calls the current version makes in addition. Everything recorded still happens, in the same order. */
    added?: string[];
    /** Calls only the recorded, or only the current version makes, each with inputs for which that is so. */
    stopped?: { call: string; inputs: string }[]; started?: { call: string; inputs: string }[];
    /** Limits the requirement names, on whose side both versions behaved the same although they differ elsewhere. */
    unaffected?: { name: string; op: string; n: number; inside: number; example: { inputs: string; result: string } | null }[];
}
const COMPARISON_ROUNDS = 150;

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** Limits written in words: "50 or more", "at most three times", "never more than 20 percent". */
export function limitsIn(requirement: string): { op: string; n: number }[] {
    const N = String.raw`[^\w\d-]{0,3}(\d+(?:\.\d+)?|${NUMBER_WORDS.join("|")})\b`, text = requirement.toLowerCase();
    const patterns: [RegExp, string][] = [
        [new RegExp(String.raw`\b(?:at least|no less than|minimum of|starting at)${N}`, "g"), ">="], [new RegExp(String.raw`${N} (?:or|and) (?:more|above|over|higher|up|older|longer|later)\b`, "g"), ">="],
        [new RegExp(String.raw`\b(?:at most|up to|(?:no|not) more than|maximum of)${N}`, "g"), "<="], [new RegExp(String.raw`${N} (?:or|and) (?:less|fewer|below|under|younger|shorter|earlier)\b`, "g"), "<="],
        [new RegExp(String.raw`(?<!\b(?:no|not) )\b(?:more than|above|over|exceed(?:s|ing)?|greater than)${N}`, "g"), ">"], [new RegExp(String.raw`(?<!\bno )\b(?:less than|fewer than|below|under)${N}`, "g"), "<"]];
    return patterns.flatMap(([pattern, op]) => [...text.matchAll(pattern)].map(match => ({ op, n: NUMBER_WORDS.includes(match[1]) ? NUMBER_WORDS.indexOf(match[1]) : Number(match[1]) }))).slice(0, 4);
}

/** Undefined when a version is unknown or the trees cannot be interpreted at all. */
export async function compareVersions(data: AnalysisData, onError: (error: string) => void = () => {}): Promise<VersionComparison | undefined> {
    if (!data.before?.shape || !data.after.shape) return undefined;
    const source = `function analyze(data) { return {answer: JSON.stringify(__compareVersions(data.before, data.after, ${COMPARISON_ROUNDS}, ${JSON.stringify(limitsIn(data.requirement))})), findings: []}; }`;
    try {
        const { text, error } = await runInWorker(source, JSON.stringify({ data, params: {} }), COMPARISON_LIMIT_MS);
        // Without this the review silently loses its strongest evidence.
        if (error !== undefined) onError(error);
        return typeof text === "string" ? JSON.parse((JSON.parse(text) as { answer: string }).answer) as VersionComparison : undefined;
    } catch (error) { onError(String(error)); return undefined; }
}

/** Example outcome of the changed method, alone or followed by another method. Shows the names a rule can use. */
export interface RulePreview { values: Record<string, unknown>; result: Record<string, unknown>; other?: Record<string, unknown> }
interface RuleExample { inputs: string; before: string; after: string; otherBefore?: string; otherAfter?: string }
interface RuleTally {
    inputs: number; broken: number; repaired: number; alreadyBroken: number; different: number; undecided: number; notices: boolean;
    reason: string | null; example: RuleExample | null; already: RuleExample | null; held: RuleExample | null; imprecise: boolean; error: string | null;
    /** Differing inputs the condition of the rule covers, an example it leaves out although what it demands changed there, and what the change affected. */
    inScope: number; outside: RuleExample | null; aspects: string[];
}
export type RuleOutcome = { kind: "broken" | "holds"; inputs: number; example: RuleExample; imprecise: boolean } | { kind: "unusable"; why: string };

export const MAX_RULE = 400;
const RULE_ROUNDS = 120;
const findOther = (symbol: string | undefined) => symbol ? `data.methods.find(m => m.owner + "#" + m.name === ${JSON.stringify(symbol)})` : "undefined";

export async function inSandbox<T>(body: string, data: AnalysisData): Promise<{ value?: T; error?: string }> {
    const { text, error } = await runInWorker(`function analyze(data) { return {answer: JSON.stringify(${body}), findings: []}; }`, JSON.stringify({ data, params: {} }), COMPARISON_LIMIT_MS);
    return error !== undefined ? { error } : { value: JSON.parse((JSON.parse(String(text)) as { answer: string }).answer) as T };
}

/** Something two methods did together on every input with the recorded code. */
export interface Relation { then: string; kind: "broken" | "holds"; text: string; /** The relation in words and one example of it, for a broken one. */ says?: string; example?: { inputs: string; before: string; after: string } }
const MAX_RELATIONS = 8;
const RELATION_ROUNDS = 60;

/**
 * Relations between the changed method and another one, tried without a model: a value ends where it started, two
 * results add up to an input, an action happens afterwards. Only one that the recorded version always obeyed, and the current
 * one does not, is reported as broken. `withNewCalls` also tries that the other method leaves a call out, which a change can end as well; one that only the current code obeys shows that both were changed together.
 */
export async function relationsBetween(data: AnalysisData, others: string[], withNewCalls = false): Promise<Relation[]> {
    if (!data.before?.shape || !data.after.shape || !others.length) return [];
    const previews = await rulePreviews(data, others);
    const candidates = others.flatMap((then, i) => {
        const preview = previews[i], method = data.methods.find(m => m.shape && m.owner + "#" + m.name === then);
        if (!preview?.other || !method) return [];
        const { values, result, other } = preview, q = (name: string) => JSON.stringify(name), numeric = Object.keys(values).filter(name => typeof values[name] === "number");
        const writes = new Set(Object.keys(result.state as object));
        return [
            ...numeric.filter(name => writes.has(name)).map(name => ({ then, rule: `other.state[${q(name)}] === values[${q(name)}]`, says: `${name} ends at the value it started with` })),
            ...(typeof result.returned === "number" && typeof other.returned === "number" ? numeric.map(name =>
                ({ then, rule: `result.returned + other.returned === values[${q(name)}]`, says: `what ${data.after.name} and ${then} return adds up to ${name}` })) : []),
            // Reads and setters are no actions of their own.
            ...(writes.size ? [...new Set(method.calls)].filter(call => call.includes(".") && !/\.(?:get|is|has|set|equals|add|stream)(?:[A-Z]\w*)?$/.test(call)).flatMap(call => [
                { then, rule: `other.calls.some(c => c.startsWith(${q(call + "(")}))`, says: `${then} calls ${call}` },
                ...(withNewCalls ? [{ then, rule: `!other.calls.some(c => c.startsWith(${q(call + "(")}))`, says: `${then} does not call ${call}` }] : [])]) : [])
        ];
    }).slice(0, MAX_RELATIONS);
    if (!candidates.length) return [];
    const { value } = await inSandbox<RuleTally[]>("[" + candidates.map(({ rule, then }) =>
        `__checkRule(data, ${findOther(then)}, (values, result, other) => (${normalizeRule(rule)}), [], ${RELATION_ROUNDS})`).join(", ") + "]", data).catch(() => ({ value: undefined }));
    return (value ?? []).flatMap((tally, i): Relation[] => {
        const { then, says } = candidates[i];
        if (tally.error || !tally.inputs || tally.alreadyBroken || tally.imprecise) return [];
        const run = (first: string, second?: string) => `${data.after.name} ${first}, then ${then} ${second}`;
        if (tally.broken) return [{ then, kind: "broken", says, example: { inputs: tally.example!.inputs, before: tally.example!.otherBefore ?? "", after: tally.example!.otherAfter ?? "" }, text: `Relation "${says}", when ${then} runs after ${data.after.name}: true for the recorded version on all ${tally.inputs} example inputs, no longer true for the current version. ` +
            `With ${tally.example!.inputs}: recorded: ${run(tally.example!.before, tally.example!.otherBefore)}; current: ${run(tally.example!.after, tally.example!.otherAfter)} (relation broken)` }];
        return tally.repaired && tally.held ? [{ then, kind: "holds", text: `Relation "${says}", when ${then} runs after ${data.after.name}: true for the current code on all ${tally.inputs} example inputs. The recorded version would not fit ${then} as it is now, so both were changed together. ` +
            `With ${tally.held.inputs}: ${run(tally.held.after, tally.held.otherAfter)} (relation holds)` }] : [];
    });
}

/** Both methods as they are now, run one after the other: what the reviewer otherwise has to work out in its head. */
export async function chainedExamples(data: AnalysisData): Promise<{ then: string; text: string }[]> {
    const changed = data.methods.find(m => m.symbol === data.after.symbol), written = (changed?.writes ?? []).filter(key => key.split("#")[0] !== changed?.owner);
    const others = data.methods.filter(m => m.shape && m.owner !== changed?.owner && !/^(?:get|is|set)[A-Z]/.test(m.name) &&
        written.some(key => m.reads?.includes(key) || m.writes?.includes(key))).map(m => m.owner + "#" + m.name).slice(0, 2);
    const show = (run: Record<string, unknown>) => [run.threw ? "throws " + String(run.threw) : "returned" in run ? "returns " + JSON.stringify(run.returned) : "",
        (run.calls as string[]).length ? "calls " + (run.calls as string[]).join(", then ") : ""].filter(Boolean).join(" and ") || "does nothing";
    return (others.length ? await rulePreviews(data, others) : []).flatMap((preview, i) => {
        if (!preview?.other) return [];
        const { values, result, other } = preview, states = [result.state, other.state] as Record<string, unknown>[];
        const steps = Object.keys(states[1]).slice(0, 3).map(name => `${name}: ${name in values ? JSON.stringify(values[name]) + " at the start, " : ""}` +
            `${name in states[0] ? JSON.stringify(states[0][name]) + ` after ${data.after.name}, ` : ""}${JSON.stringify(states[1][name])} after ${others[i]}`);
        const inputs = Object.entries(values).map(([name, value]) => `${name} = ${JSON.stringify(value)}`).join(", ");
        return [{ then: others[i], text: `Current code run in order${inputs ? " with " + inputs : ""}: ${data.after.name} ${show(result)}; then ${others[i]} ${show(other)}. ${steps.join("; ")} (both as they are now)` }];
    });
}

/** How the current version behaved, for the reviewer: an example, never the combination of old code with today's other method. */
export function describeRule(rule: string, outcome: Exclude<RuleOutcome, { kind: "unusable" }>, then?: string): string {
    const { example } = outcome, chain = then ? `, checked after ${then} ran on the result` : "";
    const now = `the current version ${example.after}${example.otherAfter ? `, then ${then} ${example.otherAfter}` : ""}`;
    const division = outcome.imprecise ? " Division was computed without rounding." : "";
    return outcome.kind === "broken"
        ? `Rule "${rule}"${chain}: the recorded version obeyed it on all ${outcome.inputs} example inputs, the current version does not. With ${example.inputs}: the recorded version ${example.before}` +
            `${example.otherBefore ? `, then ${then} ${example.otherBefore}` : ""}; ${now}.${division} (rule broken)`
        : `Rule "${rule}"${chain}: the current version obeys it on all ${outcome.inputs} example inputs, also where it behaves differently from the recorded version. With ${example.inputs}: ${now}.${division} (rule holds)`;
}

/** One entry per name in `others`; null where the methods cannot be run. */
export async function rulePreviews(data: AnalysisData, others: (string | undefined)[]): Promise<(RulePreview | null)[]> {
    if (!data.before?.shape || !data.after.shape) return others.map(() => null);
    const { value } = await inSandbox<(RulePreview | null)[]>(`__previews(data, [${others.map(findOther).join(", ")}])`, data).catch(() => ({ value: undefined }));
    return value ?? others.map(() => null);
}

/** Accepts what models write for an expression, and makes == tolerate rounding: 0.8 * p + 0.2 * p is p. */
export function normalizeRule(source: string, parameters: string[] = []): string {
    const own = parameters.filter(name => /^\w+$/.test(name) && !["values", "result", "other"].includes(name) && !new RegExp(`\\b${name}\\s*(?:,[\\w\\s,]*)?\\)?\\s*=>`).test(source));
    const text = source.trim().replace(/^(?:const|let|var)\s+\w+\s*=\s*/, "").replace(/^(?:function\s*\w*\s*)?\(?[\w\s,{}]*\)?\s*=>\s*(?!\s*\{)/, "").replace(/^return\b\s*/, "").replace(/;\s*$/, "").trim();
    // Split again for every step: a rewritten name is a text from then on.
    const outside = (from: string, change: (part: string) => string) => from.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => i % 2 ? part : change(part)).join("");
    const steps: ((part: string) => string)[] = [
        // result.threw instanceof InvalidTokenException, result.threw === InvalidTokenException
        part => part.replace(/\b((?:result|other)(?:\.\w+)?)\s+instanceof\s+(?:\w+\.)*(\w+)/g, '__instance($1, "$2")'),
        part => part.replace(/(?<![\w.$])([A-Z]\w*(?:Exception|Error))\b(?![\w.(])/g, '"$1"'),
        // MINIMUM_AGE is a constant of the class.
        part => part.replace(/(?<![\w.$])([A-Z][A-Z0-9_]+)\b(?![\w.($])/g, '__constant("$1")'),
        // Java habits: values.item.getStock() and Status.NEW.
        part => part.replace(/\b(values|(?:result|other)\.state)\.((?:\w+\.)+(?:get|is|has)[A-Z]\w*\(\))/g, '$1["$2"]'),
        part => part.replace(/(?<![\w.])(?!Math\.|Number\.)((?:[A-Z][\w$]*\.)+[A-Z][A-Z0-9_]+)\b(?!\s*\()/g, '"$1"'),
        // quantity * item.getPackSize() can only mean the inputs.
        part => part.replace(/(?<![\w.$\]])((?!(?:values|result|other|Math|Number)\b)[a-z]\w*(?:\.\w+)*\.(?:get|is|has)[A-Z]\w*\(\))/g, (match, name: string) =>
            new RegExp(`\\b${name.split(".")[0]}\\s*=>`).test(source) ? match : `values["${name}"]`),
        part => part.replace(/(?<![\w.$])[A-Za-z_]\w*(?![\w$(:])/g, word => own.includes(word) ? `values["${word}"]` : word)
    ];
    const call = String.raw`\.calls\.indexOf\(\s*("[^"]*"|'[^']*')\s*\)`;
    const ordered = text.replace(new RegExp(String.raw`\b(result|other)${call}\s*([<>])\s*\1${call}`, "g"), (_, run: string, a: string, sign: string, b: string) =>
        `__ordered(${run}.calls, ${sign === "<" ? `${a}, ${b}` : `${b}, ${a}`})`);
    return tolerant(steps.reduce(outside, ordered));
}

/** Rewrites a === b as __same(a, b), outside texts. Operands end at the nearest bracket, comma or logical operator. */
function tolerant(text: string): string {
    if (text.includes("`")) return text;
    // Same length as the original, so positions carry over.
    const bare = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, match => "_".repeat(match.length));
    const inserts: { at: number; skip: number; text: string }[] = [];
    for (const { index, 0: operator } of bare.matchAll(/(?<![<>=!])[!=]==?(?![=>])/g)) {
        let start = index, end = index + operator.length, depth = 0;
        for (; start > 0; start--) {
            const c = bare[start - 1];
            if (/[)\]}]/.test(c)) depth++;
            else if (/[([{]/.test(c) && depth-- === 0) break;
            else if (!depth && (/[,?:]/.test(c) || /(?:&&|\|\||=>)$/.test(bare.slice(0, start)))) break;
        }
        depth = 0;
        for (; end < bare.length; end++) {
            const c = bare[end];
            if (/[([{]/.test(c)) depth++;
            else if (/[)\]}]/.test(c) && depth-- === 0) break;
            else if (!depth && (/[,?:]/.test(c) || /^(?:&&|\|\|)/.test(bare.slice(end)))) break;
        }
        inserts.push({ at: start, skip: 0, text: ` ${operator[0] === "!" ? "!" : ""}__same(` }, { at: index, skip: operator.length, text: "," }, { at: end, skip: 0, text: ") " });
    }
    // Closing before opening at the same place, and from the end so that earlier positions stay valid.
    inserts.sort((x, y) => y.at - x.at || Number(y.text === ") ") - Number(x.text === ") "));
    return inserts.reduce((out, { at, skip, text: added }) => out.slice(0, at) + added + out.slice(at + skip), text);
}

/** Methods of other classes that use a value the changed method writes, when the rule is about what is written. */
function usersOfWritten(data: AnalysisData, rule: string): string[] {
    const changed = data.methods.find(m => m.symbol === data.after.symbol), written = (changed?.writes ?? []).filter(key => key.split("#")[0] !== changed?.owner &&
        new RegExp(String.raw`\bresult\b[\s\S]*\b(?:get|is|set)?${key.split("#")[1]}\b`, "i").test(rule.replace(/\bvalues(?:\.[\w.]+(?:\(\))?|\[[^\]]*\])/g, "")));
    return data.methods.filter(m => m.shape && m.owner !== changed?.owner && !/^(?:get|is|set)[A-Z]/.test(m.name) &&
        written.some(key => m.reads?.includes(key) || m.writes?.includes(key))).map(m => m.owner + "#" + m.name);
}

const describeExample = (example: RuleExample) => `With ${example.inputs}: the recorded version ${example.before}${example.otherBefore ? `, then ${example.otherBefore}` : ""}; ` +
    `the current version ${example.after}${example.otherAfter ? `, then ${example.otherAfter}` : ""}`;

/** Splits at an operator outside brackets and texts. */
function splitTop(text: string, operator: string): string[] {
    const bare = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, match => "_".repeat(match.length)), parts: string[] = [];
    let depth = 0, from = 0;
    for (let i = 0; i < bare.length; i++) {
        if (/[([{]/.test(bare[i])) depth++;
        else if (/[)\]}]/.test(bare[i])) depth--;
        else if (!depth && bare.startsWith(operator, i)) { parts.push(text.slice(from, i)); i += operator.length - 1; from = i + 1; }
    }
    return [...parts, text.slice(from)].map(part => part.trim());
}

/** The cases a rule is about and what it demands of them; undefined when it is not written as such. */
export function conditionsOf(rule: string, parameters: string[] = []): { conditions: string[]; demand: string } | undefined {
    const text = rule.trim().replace(/^return\b\s*/, "").replace(/;\s*$/, ""), aboutInputs = (part: string) => (/\bvalues\b|(?<![\w.])[a-z]\w*(?:\.\w+)*\.(?:get|is|has)[A-Z]\w*\(\)/.test(part) || parameters.some(name => new RegExp(`(?<![\\w.$"'])${name}\\b`).test(part))) && !/\b(?:result|other)\b/.test(part);
    if (/=>\s*[{(]?\s*(?:values|result|other)\b/.test(text) && /^\(?[\w\s,]*\)?\s*=>/.test(text)) return undefined;
    const [condition, rest, ...more] = splitTop(text, "?");
    if (rest !== undefined && !more.length) {
        const [demand, otherwise, ...extra] = splitTop(rest, ":");
        return otherwise === "true" && !extra.length && splitTop(condition, "||").length === 1 && aboutInputs(condition) ? { conditions: splitTop(condition, "&&"), demand } : undefined;
    }
    const either = splitTop(text, "||");
    if (either.length > 1) {
        const inputs = either.filter(aboutInputs), demands = either.filter(part => !aboutInputs(part));
        return inputs.length && demands.length ? { conditions: inputs.map(part => `!(${part})`), demand: demands.join(" || ") } : undefined;
    }
    // "total === 50 && fee === 0" is false for every other total, so it can only mean "if".
    const all = splitTop(text, "&&"), inputs = all.filter(aboutInputs), demands = all.filter(part => !aboutInputs(part));
    return inputs.length && demands.length ? { conditions: inputs, demand: demands.join(" && ") } : undefined;
}
const asRule = (conditions: string[], demand: string) => conditions.length ? `!(${conditions.join(" && ")}) || (${demand})` : demand;

/** Whether the requirement itself mentions the property or the number of a condition; then it belongs in the rule. */
function namedIn(requirement: string, condition: string): boolean {
    const stems = (text: string) => (text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z]{3,}|\d+(?:\.\d+)?/g) ?? []).map(word => word.slice(0, 5));
    const named = new Set([...stems(requirement), ...limitsIn(requirement).map(limit => String(limit.n))]);
    return stems(condition.replace(/\b(?:values|get(?=[A-Z])|true|false|null|Math)\b/g, " ")).some(stem => stem !== "get" && named.has(stem));
}

/** A constant, text or number of the rule that came in with the change: "... || channel is POST" would excuse it. */
function onlyInNewCode(data: AnalysisData, rule: string): string | undefined {
    const written = (method: AnalysisMethod | null) => {
        const lines = method?.shape ?? [], found = new Set<string>();
        lines.forEach((line, i) => {
            const literal = /^\s*\w+LiteralExpr: (.+)$/.exec(line)?.[1];
            if (literal) found.add(literal.replace(/^"(.*)"$/, "$1"));
            if (/^\s*FieldAccessExpr$/.test(line)) {
                const parts = lines.slice(i + 1, i + 5).flatMap(next => /^\s*SimpleName: (\w+)$/.exec(next)?.[1] ?? []);
                if (parts.length > 1 && /^[A-Z][A-Z0-9_]+$/.test(parts[1])) found.add(parts[0] + "." + parts[1]);
            }
        });
        return found;
    };
    const before = written(data.before), requirement = data.requirement.toLowerCase();
    return [...written(data.after)].find(value => !before.has(value) && value.length > 0 && !["0", "1", "true", "false"].includes(value) &&
        !requirement.includes(value.split(".").pop()!.toLowerCase()) && !limitsIn(requirement).some(limit => String(limit.n) === value) &&
        new RegExp(`(?<![\\w.])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.])`).test(rule));
}

/**
 * A condition the requirement does not ask for ("and weight is at most 20") can hide exactly the inputs that broke. When the
 * recorded version also obeyed the rule without it and the current one does not, the wider rule is the finding.
 */
export async function checkRule(rule: string, data: AnalysisData, then?: string): Promise<RuleOutcome & { rule?: string }> {
    const parts = conditionsOf(rule, data.methods.find(m => m.symbol === data.after.symbol)?.parameters), meant = parts && splitTop(rule, "&&").length > 1 && splitTop(rule, "||").length === 1 && splitTop(rule, "?").length === 1 ? asRule(parts.conditions, parts.demand) : rule;
    let outcome = await checkOneRule(meant, data, then), used = meant;
    // With a method in then, the calls and the state can mean those after that method. Only a rule that decides something is taken so.
    if (then && !/\bother\b/.test(meant) && /\bresult\.(?:calls|state)\b/.test(meant)) {
        const reading = meant.replace(/\bresult\.(calls|state)\b/g, "other.$1"), found = await checkOneRule(reading, data, then);
        if (found.kind !== "unusable") { outcome = found; used = reading; }
    }
    // Without its condition a rule can turn out false for the recorded version; then the condition was needed.
    if (parts && parts.conditions.length > 1 && parts.conditions.length <= 4 && outcome.kind !== "broken") {
        for (let i = 0; i < parts.conditions.length; i++) {
            if (namedIn(data.requirement, parts.conditions[i])) continue;
            const wider = asRule(parts.conditions.filter((_, at) => at !== i), parts.demand), found = await checkOneRule(wider, data, then);
            if (found.kind === "broken") return { ...found, rule: wider };
        }
    }
    if (outcome.kind === "holds") {
        // Extra conditions were tried without above; here it is about what the rule accepts as a result.
        const excused = onlyInNewCode(data, parts && used === meant ? parts.demand : used);
        if (excused) return { kind: "unusable", why: `the rule names ${excused}, which only the changed code uses and the requirement does not mention, so it may describe the change instead of the requirement. Write what the requirement asks for.` };
    }
    return outcome.kind === "unusable" || used === rule ? outcome : { ...outcome, rule: used };
}

/** Decides whether a rule the recorded version obeyed still holds. The model supplies only the rule. */
async function checkOneRule(rule: string, data: AnalysisData, then?: string): Promise<RuleOutcome> {
    const unusable = (why: string): RuleOutcome => ({ kind: "unusable", why });
    if (!then && /\bother\b/.test(rule)) return unusable('the rule uses other, so then must name the method to run after the changed one.');
    if (!data.before?.shape || !data.after.shape) return unusable("the code of one version is not available.");
    if (!rule.trim() || rule.length > MAX_RULE || /[;\n]\s*\S/.test(rule)) return unusable(`send one JavaScript expression of at most ${MAX_RULE} characters that is true when the requirement holds.`);
    if (then && !data.methods.some(m => m.shape && m.owner + "#" + m.name === then)) return unusable(`${then} is not a method in relatedMethods.`);
    const usesOther = /\bother\b/.test(rule);
    if (then && !usesOther) return unusable(`then runs ${then}, but the rule does not say what must be true of it. Use other, for example other.state["..."], and compare it with values["..."].`);
    const parameters = data.methods.filter(m => m.symbol === data.after.symbol || then && m.owner + "#" + m.name === then).flatMap(m => m.parameters ?? []);
    const numbers = [...(data.requirement + " " + rule.replace(/"[^"]*"/g, "")).matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].map(match => Number(match[0])).filter(n => n < 1e9).slice(0, 8);
    const parts = conditionsOf(rule, parameters), scope = parts?.conditions, args = "(values, result, other, __constant) =>";
    const { value: tally, error } = await inSandbox<RuleTally>(
        `__checkRule(data, ${findOther(then)}, ${args} (${normalizeRule(rule, parameters)}), ${JSON.stringify(numbers)}, ${RULE_ROUNDS}${scope ? `, ${args} (${normalizeRule(scope.map(part => `(${part})`).join(" && "), parameters)}), ${args} (${normalizeRule(parts!.demand, parameters)})` : ""})`, data);
    const failed = error ?? tally?.error;
    if (failed || !tally) return unusable(clean(/^SyntaxError|ReferenceError/.test(failed ?? "") || /is not defined/.test(failed ?? "") ? failed + ". The rule is one expression and can use only values, result, other and Math." : failed + ".", 400));
    if (!tally.inputs) return unusable("the methods could not be run to a result: " + (tally.reason ?? "unknown reason") + ".");
    if (tally.alreadyBroken) return unusable(clean(`the rule is false for the recorded version too, so it does not describe what the requirement protected. ${describeExample(tally.already!)}.` +
        (then ? ` ${then} is only known as it is now.` : ""), 600));
    // Alone, the recorded version is the whole recorded behavior: a rule only the new code obeys repeats the new code.
    // With today's other method it is a mix that never existed, so its result says nothing.
    if (tally.repaired && !usesOther) return unusable("the rule is false for the recorded version and true for the current one, so it only repeats the new calculation. Write what the requirement asked for before the change.");
    // Alone, such a rule is the old calculation again, or too weak to notice that the other method no longer fits.
    const users = !usesOther && (!tally.broken || tally.broken === tally.different) ? usersOfWritten(data, rule) : [];
    if (users.length) return unusable(`the rule only looks at the changed method${tally.broken ? " and repeats what the recorded version did" : ""}. The requirement is also about ${users.slice(0, 3).join(", ")}, which use${users.length === 1 ? "s" : ""} the changed value: ` +
        `set then to it and write what must be true of other after it ran.`);
    if (tally.broken) return { kind: "broken", inputs: tally.inputs, example: tally.example!, imprecise: tally.imprecise };
    if (!tally.notices) return unusable("the rule stays true whatever the changed method does, so it tests nothing. It must depend on result, or on what other does afterwards.");
    if (!tally.held) return unusable("both versions gave the same results on every input tried, so the rule says nothing about the change.");
    // "Someone else may approve it" is true and says nothing about a change to who may not. A limit the requirement states
    // itself is different: then the other side of it is known not to matter.
    if (!tally.inScope && tally.outside && !limitsIn(data.requirement).some(({ n }) => scope!.some(part => new RegExp(`(?<![\\w.])${n}(?![\\w.])`).test(part)))) {
        return unusable(clean(`the rule leaves out the cases the change is about. ${describeExample(tally.outside)}. Write what the requirement demands in that case.`, 600));
    }
    if (!usesOther && tally.aspects.length && !tally.aspects.some(name => new RegExp(`\\bresult\\s*\\.\\s*${name}\\b`).test(rule))) {
        return unusable(`the rule does not look at what changed. The change affects ${tally.aspects.map(name => "result." + name).join(" and ")}: write what the requirement demands of it.`);
    }
    return { kind: "holds", inputs: tally.inputs, example: tally.held, imprecise: tally.imprecise };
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
    if (!actual.ok) return { kind: "error", error: explain(actual.error, source) };
    if (!actual.result.findings.length) return { kind: "nothing", result: actual.result, tests: actual.tests };
    const blank = await runAnalysis(source, blankData(data), params);
    const invented = blank.ok ? new Set(blank.result.findings) : new Set<string>();
    if (actual.result.findings.some(finding => invented.has(finding))) {
        return { kind: "error", error: "The findings are the same without any code to analyze, so they do not come from data." };
    }
    return { kind: "found", result: actual.result, tests: actual.tests };
}
