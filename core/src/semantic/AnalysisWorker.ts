import { parentPort, workerData } from "node:worker_threads";
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from "quickjs-emscripten-core";
import { METHOD_RUNNER } from "./MethodRunner.js";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";

/** Worker half of AnalysisSandbox: one analysis per thread, evaluated only inside the WebAssembly engine. */
const MEMORY_LIMIT = 48 * 1024 * 1024;
const STACK_LIMIT = 512 * 1024;

/** Helpers documented to the model in ANALYSIS_GUIDE. */
const PRELUDE = String.raw`
"use strict";
/** Models treat a tree as a list. A field that does not exist must fail: "undefined" would become a wrong finding. */
const __nodeHelpers = Object.fromEntries(["some", "find", "filter", "map", "flatMap", "forEach", "every"].map(name => [name, {value: function (f) { return nodes(this)[name](f); }}]));
for (const name of ["name", "value", "expression", "arguments", "args", "scope", "target", "body", "operator", "left", "right"]) __nodeHelpers[name] = {get() {
    throw new Error("a tree node has no " + name + ", only type, text, children and parent. Use calls(tree, \"order.save\"), names(node) or code(node)"); }};
__nodeHelpers.condition = {get() { return this.type === "IfStmt" ? this.children[0] : undefined; }};
const __Node = Object.create(Object.prototype, __nodeHelpers);
const __parse = shape => {
    if (!shape) return null;
    const stack = [];
    let root = null, numbers = 0, texts = 0;
    for (const line of shape) {
        const depth = (line.length - line.trimStart().length) / 2, text = line.trim(), at = text.indexOf(": ");
        const node = Object.assign(Object.create(__Node), {type: at < 0 ? text : text.slice(0, at), text: at < 0 ? "" : text.slice(at + 2), children: [], parent: null});
        if (/^(Integer|Long|Double)LiteralExpr$/.test(node.type)) node.ordinal = ++numbers;
        else if (/^(String|Char|TextBlock)LiteralExpr$/.test(node.type)) node.ordinal = ++texts;
        if (depth === 0) root = node;
        else { node.parent = stack[depth - 1]; if (!node.parent) return null; node.parent.children.push(node); }
        stack[depth] = node;
        stack.length = depth + 1;
    }
    return root;
};
const nodes = (tree, type) => {
    const out = [];
    const visit = node => { if (!type || node.type === type) out.push(node); node.children.forEach(visit); };
    if (tree) visit(tree);
    return out;
};
const code = node => {
    if (!node) return "";
    const c = node.children;
    switch (node.type) {
        case "SimpleName": case "BooleanLiteralExpr": return node.text;
        case "NameExpr": return code(c[0]);
        case "ThisExpr": return "this";
        case "FieldAccessExpr": return c.map(code).join(".");
        case "UnaryExpr": return node.text + code(c[0]);
        case "BinaryExpr": case "AssignExpr": return code(c[0]) + " " + node.text + " " + code(c[1]);
        case "EnclosedExpr": return "(" + code(c[0]) + ")";
        case "MethodCallExpr": {
            const i = c.findIndex(x => x.type === "SimpleName");
            return c.slice(0, i).map(code).concat(code(c[i])).join(".") + "(" + c.slice(i + 1).map(code).join(", ") + ")";
        }
        default: return node.type.endsWith("LiteralExpr") ? node.text || "<literal>" : node.type + "(" + c.map(code).join(", ") + ")";
    }
};
const calls = (tree, wanted) => nodes(tree, "MethodCallExpr").map(node => {
    const i = node.children.findIndex(x => x.type === "SimpleName");
    return {name: node.children[i].text, target: node.children.slice(0, i).map(code).join("."),
        args: node.children.slice(i + 1).map(code), node};
}).filter(c => !wanted || c.name === wanted || c.target + "." + c.name === wanted);
const names = node => [...new Set(nodes(node, "SimpleName").map(n => n.text))];
delete Math.random;
delete globalThis.Date;
`;

async function main(source: string, input: string, timeLimit: number): Promise<{ text?: unknown; error?: string }> {
    // The variant is CommonJS; bundlers and Node expose its default export differently.
    const loaded = variant as unknown as { default?: unknown };
    const module = await newQuickJSWASMModuleFromVariant(
        (loaded.default ?? loaded) as Parameters<typeof newQuickJSWASMModuleFromVariant>[0]);
    const runtime = module.newRuntime();
    runtime.setMemoryLimit(MEMORY_LIMIT);
    runtime.setMaxStackSize(STACK_LIMIT);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeLimit));
    const vm = runtime.newContext();
    const handle = vm.newString(input);
    vm.setProp(vm.global, "__input", handle);
    const program = PRELUDE + METHOD_RUNNER + `
const __in = JSON.parse(__input);
delete globalThis.__input;
/** {MAX: "500"}, which models also search as a list of {name, value}. */
const __constants = given => {
    const list = Object.entries(given || {}).map(([name, value]) => ({name, value})), view = {...given};
    for (const name of ["find", "filter", "map", "some", "forEach"]) if (!(name in (given || {}))) Object.defineProperty(view, name, {value: f => list[name](f)});
    return view;
};
const __method = m => m && {...m, shape: undefined, tree: __parse(m.shape), constants: __constants(m.constants)};
/** Models read owner, reads and writes of the reviewed method as they do for the others. */
const __reviewed = m => {
    const own = __in.data.methods.find(other => other.symbol === m.symbol) || {};
    return {owner: own.owner || "", reads: own.reads || [], writes: own.writes || [], annotations: own.annotations || [], parameters: own.parameters || [], ...m};
};
const __data = {...__in.data, before: __method(__in.data.before), after: __method(__reviewed(__in.data.after)), methods: __in.data.methods.map(__method)};
const __projectMethods = __data.methods;
/** A wrong field name is undefined in JavaScript, and the error it causes later does not say what was wrong. */
const __documented = data => new Proxy(data, {get: (target, name) => {
    if (typeof name !== "string" || name in target || name === "toJSON") return target[name];
    // The input calls it changedMethod, so the model does too.
    if (["changedMethod", "method", "current", "new"].includes(name)) return target.after;
    if (["recorded", "previous", "old"].includes(name)) return target.before;
    if (name === "constants" && target.after) return target.after.constants;
    throw new Error("data." + name + " does not exist. data has before and after (the changed method in both versions), methods, delta and requirement");
}});
const __run = (() => {
${source}
;return analyze; })();
// Every parameter arrives as text. "100" is meant as a number, and "100" + 1 would be "1001".
const __params = Object.fromEntries(Object.entries(__in.params).map(([k, v]) => [k, /^-?\\d+(\\.\\d+)?$/.test(v) ? Number(v) : v]));
const __out = __run(__documented(__data), __params);
JSON.stringify({answer: __out && __out.answer, findings: __out && __out.findings, tests: __testSummary()});`;
    // Nothing is disposed: the thread, and the engine with it, ends after this one result.
    const evaluated = vm.evalCode(program, "analysis.js");
    if (!evaluated.error) return { text: vm.dump(evaluated.value) as unknown };
    const thrown = vm.dump(evaluated.error) as { name?: string; message?: string } | string;
    return { error: typeof thrown === "object" ? `${thrown?.name}: ${thrown?.message}` : String(thrown) };
}

const { source, input, timeLimit } = workerData as { source: string; input: string; timeLimit: number };
main(source, input, timeLimit).catch((error: unknown) => ({ error: String(error) })).then(outcome => parentPort!.postMessage(outcome));
