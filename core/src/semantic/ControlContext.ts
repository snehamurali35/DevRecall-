import { shorten } from "./ShownValues.js";

/**
 * Derives control-flow context facts (guards, branches, loops, try/finally,
 * early exits) from the analyzer's `semanticShape`. This is purely
 * lexical: it says WHERE a call sits, not whether it runs.
 */
export interface ShapeNode { name: string; detail?: string; children: ShapeNode[]; parent?: ShapeNode; index: number }

const LOOPS = new Set(["ForStmt", "ForEachStmt", "WhileStmt", "DoStmt"]);
const MAX_COND = 100;
const MAX_FACTS = 12;
const MAX_TEXT = 160;
export const CONTEXT_COMPLETE = "Call context coverage: complete bounded lexical shape";
export const CONTEXT_PARTIAL = "Call context coverage: incomplete; do not infer missing context";

export function parseShape(lines: string[]): ShapeNode | undefined {
    const root: ShapeNode = { name: "root", children: [], index: 0 };
    const stack: ShapeNode[] = [root];
    for (const line of lines) {
        const depth = (line.length - line.trimStart().length) / 2;
        const text = line.trim();
        if (!text || !Number.isInteger(depth) || depth >= stack.length) return undefined;
        const sep = text.indexOf(": ");
        const node: ShapeNode = { name: sep < 0 ? text : text.slice(0, sep),
            detail: sep < 0 ? undefined : text.slice(sep + 2), children: [], index: 0 };
        stack.length = Math.min(stack.length, depth + 1);
        const parent = stack[stack.length - 1];
        node.parent = parent;
        node.index = parent.children.length;
        parent.children.push(node);
        stack.push(node);
    }
    return root.children.length === 1 && root.children[0].name === "BlockStmt" ? root : undefined;
}

export function simpleName(node?: ShapeNode): string | undefined {
    return node?.children.find(c => c.name === "SimpleName")?.detail;
}

export function render(node: ShapeNode | undefined, values = true): string {
    if (!node) return "?";
    const inner = (child: ShapeNode | undefined) => render(child, values);
    switch (node.name) {
        case "NameExpr": return simpleName(node) ?? "?";
        case "ThisExpr": return "this";
        case "FieldAccessExpr": return inner(node.children[0]) + "." + (simpleName(node) ?? "?");
        case "UnaryExpr": return (node.detail ?? "") + inner(node.children[0]);
        case "BinaryExpr": return inner(node.children[0]) + " " + (node.detail ?? "?") + " " + inner(node.children[1]);
        case "EnclosedExpr": return "(" + inner(node.children[0]) + ")";
        case "BooleanLiteralExpr": return node.detail ?? "boolean";
        case "MethodCallExpr": {
            const nameIndex = node.children.findIndex(c => c.name === "SimpleName");
            const args = nameIndex < 0 ? ["?"] : node.children.slice(nameIndex + 1).map(inner);
            return callLabel(node) + "(" + args.join(", ") + ")";
        }
        default:
            return node.name.endsWith("LiteralExpr") ? (values && node.detail) || "<literal>" : node.name.replace(/Expr$/, "");
    }
}

/** Within a limit. When values make it too long they are left out, with a mark that still changes with them. */
export function renderWithin(node: ShapeNode | undefined, limit: number): string {
    const text = render(node), plain = render(node, false);
    return text.length <= limit || plain === text || plain.length > limit - 8 ? text : plain + shorten(text, 8);
}

/** Mirrors the Java extractor: only name or explicit `this.` scopes are retained. */
export function callLabel(call: ShapeNode): string {
    const method = call.children.find(c => c.name === "SimpleName")?.detail ?? "?";
    const scope = call.children[0];
    if (scope?.name === "NameExpr") return (simpleName(scope) ?? "?") + "." + method;
    if (scope?.name === "FieldAccessExpr" && scope.children[0]?.name === "ThisExpr") {
        return "this." + (simpleName(scope) ?? "?") + "." + method;
    }
    return method;
}

const cond = (node?: ShapeNode) => {
    const text = renderWithin(node, MAX_COND);
    return text.length <= MAX_COND ? text : "<condition omitted>";
};

function exits(node: ShapeNode | undefined): boolean {
    if (!node) return false;
    if (node.name === "ReturnStmt" || node.name === "ThrowStmt") return true;
    // Only a direct exit or a block containing exactly one exit statement.
    // A nested if/lambda/loop/try containing return does NOT imply an exit.
    return node.name === "BlockStmt" && node.children.length === 1 && exits(node.children[0]);
}

function segment(child: ShapeNode, parent: ShapeNode): string | undefined {
    switch (parent.name) {
        case "IfStmt": case "ConditionalExpr": {
            const label = parent.name === "IfStmt" ? "if" : "ternary";
            return child.index === 0 ? undefined : label + (child.index === 1 ? "-then" : "-else") +
                "(cond: " + cond(parent.children[0]) + ")";
        }
        case "BinaryExpr":
            return child.index === 1 && (parent.detail === "&&" || parent.detail === "||")
                ? "short-circuit-right(" + parent.detail + "; left: " + cond(parent.children[0]) + ")" : undefined;
        case "TryStmt": {
            if (child.name === "CatchClause") return "catch";
            if (child.name !== "BlockStmt") return "try-resource";
            const firstBlock = parent.children.find(c => c.name === "BlockStmt");
            return child === firstBlock ? "try" : "finally";
        }
        case "SynchronizedStmt": return child.index === 0 ? undefined : "synchronized";
        case "LambdaExpr": return "lambda (deferred execution possible)";
        case "MethodDeclaration": return "nested method (separate execution)";
        case "ObjectCreationExpr": return "object creation context";
        case "SwitchEntry": return "switch-case";
        default: return LOOPS.has(parent.name) ? "loop" : undefined;
    }
}

function contextOf(call: ShapeNode): string {
    const parts: string[] = [];
    for (let node: ShapeNode = call; node.parent; node = node.parent) {
        const parent = node.parent;
        const part = segment(node, parent);
        if (part) parts.unshift(part);
        // Guard idiom: an earlier sibling `if (x) { ...return/throw }` without else.
        if (parent.name === "BlockStmt") {
            for (const sibling of parent.children.slice(0, node.index)) {
                if (sibling.name === "IfStmt" && sibling.children.length === 2 && exits(sibling.children[1])) {
                    parts.unshift("after-early-exit(cond: " + cond(sibling.children[0]) + ")");
                }
            }
        }
        // An enclosing lambda or nested method does not inherit a runtime
        // guarantee from the caller's earlier return.
        if (parent.name === "LambdaExpr" || parent.name === "MethodDeclaration") break;
    }
    return parts.length ? parts.join(" > ") : "no enclosing context observed";
}

/** Bounded, deterministic context facts, one per distinct (call, context). */
export function controlContextFacts(shape: string[] | undefined, complete: boolean | undefined, expectedCalls?: string[]): string[] {
    if (!shape?.length) return [];
    // The Java extractor elides whole subtrees on the depth/node limit.
    // Reconstructing a partial tree could misidentify an else or finally block.
    if (complete !== true) return [CONTEXT_PARTIAL];
    const root = parseShape(shape);
    if (!root) return [CONTEXT_PARTIAL];
    const seen = new Map<string, number>();
    const observed: string[] = [];
    const visit = (node: ShapeNode) => {
        if (node.name === "MethodCallExpr") {
            const label = callLabel(node);
            observed.push(label);
            const key = label + " · " + contextOf(node);
            seen.set(key, (seen.get(key) ?? 0) + 1);
        }
        node.children.forEach(visit);
    };
    root.children.forEach(visit);
    // Check reconstructed labels against separately extracted AST call names.
    // A parser-order or redaction mismatch must not become a historical delta.
    if (expectedCalls && JSON.stringify([...expectedCalls].sort()) !== JSON.stringify(observed.sort())) {
        return [CONTEXT_PARTIAL];
    }
    const all = [...seen].map(([key, count]) =>
        "Call context: " + key + (count > 1 ? " ×" + count : ""));
    const facts = all.filter(text => text.length <= MAX_TEXT && !text.includes("<condition omitted>") && !text.includes("?"))
        .slice(0, MAX_FACTS);
    return [...facts, facts.length === all.length ? CONTEXT_COMPLETE : CONTEXT_PARTIAL];
}
