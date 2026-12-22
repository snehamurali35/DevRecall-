/**
 * Runs model-written analysis code in a separate JavaScript engine compiled to WebAssembly.
 * The code sees only a JSON copy of analyzer facts. No host function, module loader, file,
 * network, process or timer exists inside, and memory, stack and time are bounded.
 */
export interface AnalysisResult {
    answer: string;
    findings: string[];
}
export type SandboxOutcome = {
    ok: true;
    result: AnalysisResult;
} | {
    ok: false;
    error: string;
};
export declare const MAX_CODE = 4000;
/** The contract given to the model. Keep in step with PRELUDE in AnalysisWorker and AnalysisData. */
export declare const ANALYSIS_GUIDE = "Write plain JavaScript: function analyze(data, params) { ...; return {answer: \"one sentence\", findings: [\"Class#method: detail\", ...]}; }\ndata.before / data.after: the changed method, {symbol, name, calls:[\"payments.refund\"], facts:[text], tree}. data.before or a tree can be null when unknown.\ndata.methods: methods across the project, [{file, symbol, owner, name, annotations, calls, returnType, tree, reads, writes}]; tree is null for interface methods; reads and writes list properties such as \"demo.Order#status\".\ndata.delta: [text] describing the change. params: {name: string} values you supply; use params instead of hard-coding names so the function can be reused. Every params.x used in the code must also be listed in params with a value. Names are camelCase: params.methodName, never params.method-name.\nA tree node is {type, text, children, parent}. type is a JavaParser class: BlockStmt, IfStmt (children: condition, then, else), ReturnStmt, ThrowStmt, TryStmt, ForEachStmt, MethodCallExpr, AssignExpr (children: target, value), BinaryExpr, UnaryExpr, NameExpr, SimpleName, BooleanLiteralExpr.\nHelpers: nodes(tree, \"IfStmt\") all nodes of a type, calls(tree) -> [{name, target, args, node}], calls(tree, \"order.save\") only those calls, names(node) identifiers inside, code(node) short text.\nString and number values are not available. There is no file, network, import, require or console.\nfindings must name the methods or conditions found in data; return findings: [] when nothing was found.\nComplete example of one question:\n{\"question\":\"What do the methods that read the status return?\",\"check\":\"code\",\"call\":\"none\",\"assume\":[],\"name\":\"property-readers\",\"params\":[{\"name\":\"property\",\"value\":\"demo.Order#status\"}],\"code\":\"function analyze(data, params) {\\n  const readers = data.methods.filter(m => m.reads.includes(params.property));\\n  return {answer: 'Methods reading ' + params.property, findings: readers.map(m => m.owner + '#' + m.name + ': ' + nodes(m.tree, 'ReturnStmt').map(r => code(r.children[0])).join('; '))};\\n}\"}";
export declare const parameterName: (name: string) => string;
/** Parameters are strings, so `params.method-name` can only have meant a name, never a subtraction. */
export declare function normalizeCode(source: string): string;
/** Bundled hosts must say where the worker script was emitted; Node finds it beside this file. */
export declare function setAnalysisWorker(file: string): void;
export declare function runAnalysis(source: string, data: unknown, params: Record<string, string>): Promise<SandboxOutcome>;
/** The same input with every code fact removed. A result that survives this did not come from the code. */
export declare function blankData(data: AnalysisData): AnalysisData;
export interface AnalysisMethod {
    symbol: string;
    name: string;
    calls: string[];
    facts: string[];
    shape: string[] | null;
}
export interface ProjectMethod {
    file: string;
    symbol: string;
    owner: string;
    name: string;
    annotations: string[];
    calls: string[];
    returnType: string;
    shape: string[] | null;
    /** Candidate properties such as "demo.Membership#active", from the analyzer's data-access facts. */
    reads?: string[];
    writes?: string[];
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
export type GroundedOutcome = {
    kind: "found" | "nothing";
    result: AnalysisResult;
} | {
    kind: "error";
    error: string;
};
/** Runs the analysis, then again on blank input, so a hard-coded answer is never treated as evidence. */
export declare function runGrounded(source: string, data: AnalysisData, params: Record<string, string>): Promise<GroundedOutcome>;
