/**
 * Runs model-written analysis code in a separate JavaScript engine compiled to WebAssembly.
 * The code sees only a JSON copy of analyzer facts. No host function, module loader, file,
 * network, process or timer exists inside, and memory, stack and time are bounded.
 */
export interface AnalysisResult {
    answer: string;
    findings: string[];
}
/** Inputs on which the analysis ran both versions to a result, and on how many of them the versions differed. */
export interface TestedInputs {
    inputs: number;
    different: number;
    examples?: TestedExample[];
}
/** What the interpreter itself returned for one input, not what the analysis says about it. */
export interface TestedExample {
    inputs: [string, string][];
    before: TestedRun;
    after: TestedRun;
}
interface TestedRun {
    returned: string;
    threw: string | null;
    calls: string[];
}
export type SandboxOutcome = {
    ok: true;
    result: AnalysisResult;
    tests: TestedInputs;
} | {
    ok: false;
    error: string;
};
export declare const MAX_CODE = 4000;
/** The contract given to the model. Keep in step with PRELUDE in AnalysisWorker and AnalysisData. */
export declare const RULE_GUIDE = "Write what the requirement says must be true, as ONE JavaScript expression in code. DevRecall chooses the inputs, runs the recorded and the current version and reports whether the rule still holds.\nIn question, first say it in words: \"When <these inputs>, <the method> must <do this>\". The code says the same.\nDo not write a function, choose inputs or compare versions yourself. A rule about some cases only is written condition ? demand : true, with no condition the requirement does not name. Use only these variables, never a parameter or getter by itself: write values[\"quantity\"], not quantity. A constant of the class can be used by its name: MAX_AMOUNT.\nvalues[\"name\"]: the value before anything ran. result: what the changed method did, {returned, threw, calls:[\"order.setStatus(Status.PAID)\"], state}. other: the same for the method named in then, which runs directly after the changed method on the state it left.\nresult.state[\"item.getStock()\"] and other.state[\"item.getStock()\"]: the value of a property afterwards. relatedMethods and example in the input show the exact names and one example outcome.\nState the REQUIREMENT, never the old calculation: a rule that repeats the old formula fails for every change. When the requirement is about two methods together, set then to the other method and write what must be true of both; otherwise then is \"none\".\nExamples: \"a refund returns exactly what was charged\" -> then \"demo.Refunds#refund\", code: other.state[\"account.getBalance()\"] === values[\"account.getBalance()\"]\n\"orders above 500 need approval\" -> then \"none\", code: values.total <= 500 || result.calls.some(c => c.startsWith(\"approvals.request\"))\n\"tax and net add up to the gross amount\" -> then \"demo.Tax#tax\", code: result.returned + other.returned === values.gross";
export declare const ANALYSIS_GUIDE = "Write plain JavaScript: function analyze(data, params) { ...; return {answer: \"one sentence\", findings: [\"Class#method: detail\", ...]}; }\ndata.before / data.after: the changed method, {symbol, name, calls:[\"payments.refund\"], facts:[text], constants, tree}. data.before or a tree can be null when unknown.\nThere is no data.changedMethod: use data.after for the current version of the changed method.\ndata.methods: methods across the project, [{file, symbol, owner, name, annotations, calls:[\"payments.refund\"], returnType, tree, reads, writes}]; calls are strings such as \"payments.refund\", never \"Class#method\", and use calls(m.tree) for objects; tree is null for interface methods; reads and writes list properties such as \"demo.Order#status\".\ndata.delta: [text] describing the change. params: {name: string} values you supply; use params instead of hard-coding names so the function can be reused. Every params.x used in the code must also be listed in params with a value. Names are camelCase: params.methodName, never params.method-name. A value such as \"100\" arrives as the number 100.\nA tree node is {type, text, children, parent}. children is an array: the condition of an IfStmt is n.children[0], never n.children.condition. A node does not know its method, so build \"Class#method\" from m. type is a JavaParser class: BlockStmt, IfStmt (children: condition, then, else), ReturnStmt, ThrowStmt, TryStmt, ForEachStmt, MethodCallExpr, AssignExpr (children: target, value), BinaryExpr, UnaryExpr, NameExpr, SimpleName, BooleanLiteralExpr.\nHelpers: nodes(tree, \"IfStmt\") all nodes of a type, calls(tree) -> [{name, target, args, node}], calls(tree, \"order.save\") only those calls, names(node) identifiers inside such as \"getStatus\" (never \"demo.Order#status\"), code(node) short text.\nWhen the requirement is about two methods together (what one adds the other removes, parts that make a total, a status one writes and another reads), find the other method in data.methods and run() or inspect it too. relatedMethods in the input lists likely ones.\nrun(method, values) executes a method (data.before, data.after or an entry of data.methods) on example values and returns {returned, threw, calls:[\"order.setStatus(Status.PAID)\"], state, undecided}; state[\"order.getStatus()\"] is a property after the run. values maps parameters, constants and getters to values: {\"amount\": 100, \"MAX_AMOUNT\": 500, \"order.isPaid()\": false, \"order.getStatus()\": \"Status.NEW\"}. undecided names a value you still have to give.\nNumbers and texts appear in the tree with their value: code(n) gives total > 100 or role.equals(\"ADMIN\"); <literal> is a hidden value. run() already uses them, and the constants in data.before.constants and data.after.constants such as {MAX_AMOUNT: \"500\"}. There is no file, network, import, require or console.\nTest a limit at the limit itself, just beside it, and between the old and the new value.\nMethod and class names are single identifiers: a phrase such as \"refund job\" matches the class RefundJob (m.owner), never m.name.\nfindings must name the methods or conditions found in data; return findings: [] when nothing was found, or when every tested input obeyed the rule. A test only counts if it runs both data.before and data.after on inputs where they differ.\nComplete example of one question:\n{\"question\":\"Which conditions depend on the status?\",\"check\":\"code\",\"call\":\"none\",\"assume\":[],\"name\":\"property-conditions\",\"params\":[{\"name\":\"property\",\"value\":\"demo.Order#status\"}],\"code\":\"function analyze(data, params) {\\n  const readers = data.methods.filter(m => m.reads.includes(params.property));\\n  return {answer: 'Conditions in methods reading ' + params.property, findings: readers.flatMap(m => nodes(m.tree, 'IfStmt').map(n => m.owner + '#' + m.name + ': if ' + code(n.children[0])))};\\n}\"}\nExample code that TESTS a rule, here \"the fee is never negative\", on both versions:\nfunction analyze(data, params) {\n  const findings = [];\n  for (const amount of [0, 10, 500]) for (const credit of [0, 50]) {\n    const old = run(data.before, {amount, credit}), now = run(data.after, {amount, credit});\n    if (now.undecided) continue;\n    if (now.returned < 0 && !(old.returned < 0)) findings.push(data.after.name + ': amount ' + amount + ', credit ' + credit + ' gave ' + old.returned + ', now gives ' + now.returned);\n  }\n  return {answer: 'Inputs where the old version obeyed the rule and the new one breaks it', findings};\n}";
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
    constants?: Record<string, string>;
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
    same: number;
    changed: number;
    expression: number;
    undecided: number;
    /** Integer division or a cast was involved, whose exact result the tree does not show. */
    imprecise: boolean;
    /** The outcome depended on a number whose value is hidden. */
    hidden: boolean;
    inputs: Record<string, string>;
    reason: string | null;
    example: {
        before: string;
        after: string;
        inputs: string[];
        resultChanged: boolean;
        callsChanged: boolean;
    } | null;
    /** The versions behaved the same and no condition, limit or construct was left untried. */
    tried?: boolean;
    /** The only difference: calls the current version makes in addition. Everything recorded still happens, in the same order. */
    added?: string[];
    /** Calls only the recorded, or only the current version makes, each with inputs for which that is so. */
    stopped?: {
        call: string;
        inputs: string;
    }[];
    started?: {
        call: string;
        inputs: string;
    }[];
    /** Limits the requirement names, on whose side both versions behaved the same although they differ elsewhere. */
    unaffected?: {
        name: string;
        op: string;
        n: number;
        inside: number;
        example: {
            inputs: string;
            result: string;
        } | null;
    }[];
}
/** Limits written in words: "50 or more", "at most three times", "never more than 20 percent". */
export declare function limitsIn(requirement: string): {
    op: string;
    n: number;
}[];
/** Undefined when a version is unknown or the trees cannot be interpreted at all. */
export declare function compareVersions(data: AnalysisData, onError?: (error: string) => void): Promise<VersionComparison | undefined>;
/** Example outcome of the changed method, alone or followed by another method. Shows the names a rule can use. */
export interface RulePreview {
    values: Record<string, unknown>;
    result: Record<string, unknown>;
    other?: Record<string, unknown>;
}
interface RuleExample {
    inputs: string;
    before: string;
    after: string;
    otherBefore?: string;
    otherAfter?: string;
}
export type RuleOutcome = {
    kind: "broken" | "holds";
    inputs: number;
    example: RuleExample;
    imprecise: boolean;
} | {
    kind: "unusable";
    why: string;
};
export declare const MAX_RULE = 400;
export declare function inSandbox<T>(body: string, data: AnalysisData): Promise<{
    value?: T;
    error?: string;
}>;
/** Something two methods did together on every input with the recorded code. */
export interface Relation {
    then: string;
    kind: "broken" | "holds";
    text: string; /** The relation in words and one example of it, for a broken one. */
    says?: string;
    example?: {
        inputs: string;
        before: string;
        after: string;
    };
}
/**
 * Relations between the changed method and another one, tried without a model: a value ends where it started, two
 * results add up to an input, an action happens afterwards. Only one that the recorded version always obeyed, and the current
 * one does not, is reported as broken. `withNewCalls` also tries that the other method leaves a call out, which a change can end as well; one that only the current code obeys shows that both were changed together.
 */
export declare function relationsBetween(data: AnalysisData, others: string[], withNewCalls?: boolean): Promise<Relation[]>;
/** Both methods as they are now, run one after the other: what the reviewer otherwise has to work out in its head. */
export declare function chainedExamples(data: AnalysisData): Promise<{
    then: string;
    text: string;
}[]>;
/** How the current version behaved, for the reviewer: an example, never the combination of old code with today's other method. */
export declare function describeRule(rule: string, outcome: Exclude<RuleOutcome, {
    kind: "unusable";
}>, then?: string): string;
/** One entry per name in `others`; null where the methods cannot be run. */
export declare function rulePreviews(data: AnalysisData, others: (string | undefined)[]): Promise<(RulePreview | null)[]>;
/** Accepts what models write for an expression, and makes == tolerate rounding: 0.8 * p + 0.2 * p is p. */
export declare function normalizeRule(source: string, parameters?: string[]): string;
/** The cases a rule is about and what it demands of them; undefined when it is not written as such. */
export declare function conditionsOf(rule: string, parameters?: string[]): {
    conditions: string[];
    demand: string;
} | undefined;
/**
 * A condition the requirement does not ask for ("and weight is at most 20") can hide exactly the inputs that broke. When the
 * recorded version also obeyed the rule without it and the current one does not, the wider rule is the finding.
 */
export declare function checkRule(rule: string, data: AnalysisData, then?: string): Promise<RuleOutcome & {
    rule?: string;
}>;
export type GroundedOutcome = {
    kind: "found" | "nothing";
    result: AnalysisResult;
    tests: TestedInputs;
} | {
    kind: "error";
    error: string;
};
/** Runs the analysis, then again on blank input, so a hard-coded answer is never treated as evidence. */
export declare function runGrounded(source: string, data: AnalysisData, params: Record<string, string>): Promise<GroundedOutcome>;
export {};
