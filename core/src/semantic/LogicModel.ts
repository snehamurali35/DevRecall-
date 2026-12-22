/**
 * A small symbolic model of WHEN each call in a method is reached, derived from the analyzer's
 * syntax shape. It lets a before/after scenario ("approved is false") be evaluated on
 * both versions locally, without running any project code. It is lexical: exceptions thrown by
 * called methods, dispatch and field changes made elsewhere are not modelled, and anything it
 * cannot represent faithfully is `unknown`, never a guess.
 */
import { CONTEXT_COMPLETE, callLabel, parseShape, renderWithin, simpleName, type ShapeNode } from "./ControlContext.js";

export type Expr =
    | { kind: "const"; value: boolean }
    | { kind: "unknown" }
    | { kind: "atom"; name: string }
    | { kind: "not"; of: Expr }
    | { kind: "and" | "or"; left: Expr; right: Expr };

export const LOGIC_COMPLETE = "Boolean logic coverage: complete";
const LOGIC_PREFIX = "Boolean logic coverage: ";
const VALUES_OMITTED = "Boolean values omitted: too many to list";
const REACH = /^Reach condition: (.+?) · (.+)$/;
const VALUE = /^Boolean value: (.+?) · (.+)$/;
const MAX_REACH = 40;
const MAX_VALUES = 16;
const MAX_FACT = 160;       // semanticFacts() truncates here; a cut expression must never be emitted
const STORED_SYNTAX = 42;   // semanticFacts() keeps at most this many syntax lines
const MAX_ATOMS = 6;
const MAX_ATOM = 80;

const TRUE: Expr = { kind: "const", value: true };
const FALSE: Expr = { kind: "const", value: false };
const UNKNOWN: Expr = { kind: "unknown" };

const not = (e: Expr): Expr => e.kind === "const" ? (e.value ? FALSE : TRUE)
    : e.kind === "unknown" ? e : e.kind === "not" ? e.of : { kind: "not", of: e };
function and(left: Expr, right: Expr): Expr {
    if (left.kind === "const") return left.value ? right : FALSE;
    if (right.kind === "const") return right.value ? left : FALSE;
    return { kind: "and", left, right };
}
const or = (left: Expr, right: Expr): Expr => {
    if (left.kind === "const") return left.value ? TRUE : right;
    if (right.kind === "const") return right.value ? TRUE : left;
    return { kind: "or", left, right };
};

export function formatExpr(e: Expr): string {
    switch (e.kind) {
        case "const": return String(e.value);
        case "unknown": return "unknown";
        case "atom": return "`" + e.name + "`";
        case "not": return "!" + (e.of.kind === "and" || e.of.kind === "or" ? "(" + formatExpr(e.of) + ")" : formatExpr(e.of));
        default: {
            const side = (s: Expr) => (s.kind === "and" || s.kind === "or") && s.kind !== e.kind
                ? "(" + formatExpr(s) + ")" : formatExpr(s);
            return side(e.left) + (e.kind === "and" ? " && " : " || ") + side(e.right);
        }
    }
}

/** Inverse of formatExpr. Anything malformed is unknown. */
export function parseExpr(text: string): Expr {
    const tokens = text.match(/`[^`]+`|&&|\|\||[!()]|true|false|unknown|\S/g) ?? [];
    let at = 0;
    const primary = (): Expr => {
        const token = tokens[at++];
        if (token === "!") return not(primary());
        if (token === "(") {
            const inner = disjunction();
            if (tokens[at++] !== ")") throw new Error("Unbalanced expression.");
            return inner;
        }
        if (token === "true") return TRUE;
        if (token === "false") return FALSE;
        if (token === "unknown") return UNKNOWN;
        if (token?.startsWith("`") && token.length > 2) return { kind: "atom", name: token.slice(1, -1) };
        throw new Error("Unexpected token.");
    };
    const conjunction = (): Expr => {
        let left = primary();
        while (tokens[at] === "&&") { at++; left = and(left, primary()); }
        return left;
    };
    const disjunction = (): Expr => {
        let left = conjunction();
        while (tokens[at] === "||") { at++; left = or(left, conjunction()); }
        return left;
    };
    try {
        const result = disjunction();
        return at === tokens.length ? result : UNKNOWN;
    } catch {
        return UNKNOWN;
    }
}

export function atomsOf(e: Expr, into = new Set<string>()): Set<string> {
    if (e.kind === "atom") into.add(e.name);
    else if (e.kind === "not") atomsOf(e.of, into);
    else if (e.kind === "and" || e.kind === "or") { atomsOf(e.left, into); atomsOf(e.right, into); }
    return into;
}

/** Three-valued evaluation: undefined means the assumptions do not settle the outcome. */
export function evaluate(e: Expr, assume: ReadonlyMap<string, boolean>): boolean | undefined {
    switch (e.kind) {
        case "const": return e.value;
        case "unknown": return undefined;
        case "atom": return assume.get(e.name);
        case "not": { const v = evaluate(e.of, assume); return v === undefined ? undefined : !v; }
        default: {
            const a = evaluate(e.left, assume), b = evaluate(e.right, assume);
            const decisive = e.kind === "or";
            if (a === decisive || b === decisive) return decisive;
            return a === undefined || b === undefined ? undefined : !decisive;
        }
    }
}

export interface LogicComparison {
    outcome: "changed" | "same" | "undetermined";
    /** Smallest assumptions found under which the two versions provably differ. */
    witness?: Map<string, boolean>;
    before?: boolean;
    after?: boolean;
}

const COMPARED = /^(.+) (<|>|==) (-?\d+(?:\.\d+)?|"[^"]*"|'[^']*')$|^(.+)\.equals\(("[^"]*")\)$/;

/** "percent > 20" and "percent > 30" are separate conditions, but no number is above 30 and not above 20. */
function possible(assume: Map<string, boolean>): boolean {
    const bySubject = new Map<string, { op: string; value: string; holds: boolean }[]>();
    for (const [name, holds] of assume) {
        const m = COMPARED.exec(name);
        if (!m) continue;
        const subject = m[1] ?? m[4];
        bySubject.set(subject, [...(bySubject.get(subject) ?? []), { op: m[2] ?? "==", value: m[3] ?? m[5], holds }]);
    }
    return [...bySubject.values()].every(tests => {
        if (tests.length < 2) return true;
        const numbers = tests.every(test => /^-?\d/.test(test.value));
        if (!numbers && tests.some(test => test.op !== "==")) return true;
        // One candidate on, beside and between all the values involved is enough to try every order.
        const sorted = [...new Set(tests.map(test => Number(test.value)))].sort((a, b) => a - b);
        const candidates: (string | number)[] = numbers
            ? [...sorted, sorted[0] - 1, sorted[sorted.length - 1] + 1, ...sorted.slice(1).map((n, i) => (n + sorted[i]) / 2)]
            : [...tests.map(test => test.value), "another value"];
        return candidates.some(candidate => tests.every(({ op, value, holds }) => holds === (!numbers ? candidate === value
            : op === "<" ? Number(candidate) < Number(value) : op === ">" ? Number(candidate) > Number(value) : Number(candidate) === Number(value))));
    });
}

/** Exhaustive over the conditions involved, up to a small bound. */
export function compareExpr(before: Expr, after: Expr): LogicComparison {
    const atoms = [...atomsOf(after, atomsOf(before))];
    if (atoms.length > MAX_ATOMS) return { outcome: "undetermined" };
    const total = 3 ** atoms.length;
    const partials: Map<string, boolean>[] = [];
    for (let n = 0; n < total; n++) {
        const assume = new Map<string, boolean>();
        let rest = n;
        for (const atom of atoms) {
            const digit = rest % 3;
            rest = Math.floor(rest / 3);
            if (digit) assume.set(atom, digit === 1);
        }
        if (possible(assume)) partials.push(assume);
    }
    partials.sort((a, b) => a.size - b.size);
    let settled = true;
    for (const assume of partials) {
        const x = evaluate(before, assume), y = evaluate(after, assume);
        if (x !== undefined && y !== undefined && x !== y) {
            return { outcome: "changed", witness: assume, before: x, after: y };
        }
        if (assume.size === atoms.length && (x === undefined || y === undefined)) settled = false;
    }
    return { outcome: settled ? "same" : "undetermined" };
}

/** Complete assignments under which the versions differ; empty when there are too many to be readable. */
export function differingCases(before: Expr, after: Expr, limit = 3): { assume: Map<string, boolean>; before: boolean; after: boolean }[] {
    const atoms = [...atomsOf(after, atomsOf(before))];
    if (!atoms.length || atoms.length > 3) return [];
    const cases = Array.from({ length: 2 ** atoms.length }, (_, n) => {
        const assume = new Map(atoms.map((atom, i) => [atom, Boolean(n & (1 << i))]));
        return { assume, before: evaluate(before, assume), after: evaluate(after, assume) };
    }).filter(c => possible(c.assume));
    return cases.flatMap(c => c.before !== undefined && c.after !== undefined && c.before !== c.after
        ? [{ assume: c.assume, before: c.before, after: c.after }] : []).slice(0, limit);
}

/** Names bound to a value inside the method; `rebound` ones no longer mean their initial value. */
class Scope {
    constructor(private readonly values = new Map<string, Expr>(), private readonly rebound = new Set<string>()) {}
    copy(): Scope { return new Scope(new Map(this.values), new Set(this.rebound)); }
    get(name: string): Expr | undefined { return this.values.get(name); }
    declare(name: string, value: Expr): void { this.values.set(name, value); }
    assign(name: string, value: Expr): void { this.values.set(name, value); this.rebound.add(name); }
    isRebound(text: string): boolean {
        return (text.match(/[A-Za-z_$][\w$]*/g) ?? []).some(word => this.rebound.has(word));
    }
}

const LOGICAL = new Set(["&&", "||", "==", "!=", "<", "<=", ">", ">="]);

function isLogical(node: ShapeNode | undefined): boolean {
    if (!node) return false;
    if (node.name === "EnclosedExpr") return isLogical(node.children[0]);
    return node.name === "BooleanLiteralExpr" || (node.name === "UnaryExpr" && node.detail === "!") ||
        (node.name === "BinaryExpr" && LOGICAL.has(node.detail ?? ""));
}

/** render() abbreviates some syntax; two different expressions must not become one condition. */
function faithful(node: ShapeNode): boolean {
    switch (node.name) {
        case "NameExpr": case "ThisExpr": case "SimpleName": return true;
        case "MethodCallExpr": {
            const nameIndex = node.children.findIndex(c => c.name === "SimpleName");
            const scope = nameIndex > 0 ? node.children[0] : undefined;
            const plain = !scope || scope.name === "NameExpr" ||
                (scope.name === "FieldAccessExpr" && scope.children[0]?.name === "ThisExpr");
            return nameIndex >= 0 && nameIndex <= 1 && plain && node.children.every(faithful);
        }
        case "FieldAccessExpr": case "EnclosedExpr": case "BinaryExpr": return node.children.every(faithful);
        case "UnaryExpr": return node.detail !== "++" && node.detail !== "--" && node.children.every(faithful);
        default: return node.name.endsWith("LiteralExpr");
    }
}

function toExpr(node: ShapeNode | undefined, scope: Scope): Expr {
    if (!node) return UNKNOWN;
    if (node.name === "EnclosedExpr") return toExpr(node.children[0], scope);
    if (node.name === "BooleanLiteralExpr") return node.detail === "true" ? TRUE : node.detail === "false" ? FALSE : UNKNOWN;
    if (node.name === "UnaryExpr" && node.detail === "!") return not(toExpr(node.children[0], scope));
    if (node.name === "ConditionalExpr") {
        const c = toExpr(node.children[0], scope);
        return or(and(c, toExpr(node.children[1], scope)), and(not(c), toExpr(node.children[2], scope)));
    }
    const atom = (text: string): Expr => text.length > MAX_ATOM || /[?`]/.test(text) || scope.isRebound(text)
        ? UNKNOWN : { kind: "atom", name: text };
    if (node.name === "BinaryExpr") {
        const [a, b] = node.children;
        if (node.detail === "&&") return and(toExpr(a, scope), toExpr(b, scope));
        if (node.detail === "||") return or(toExpr(a, scope), toExpr(b, scope));
        if (!faithful(node)) return UNKNOWN;
        const op = node.detail ?? "";
        const compared = (operator: string) => atom(renderWithin({ ...node, detail: operator }, MAX_ATOM));
        if (op === "==" || op === "!=") {
            // `approved == false` is the same condition as `!approved`.
            const literal = [a, b].find(n => n?.name === "BooleanLiteralExpr");
            const equal: Expr = literal
                ? (literal.detail === "true" ? toExpr(literal === a ? b : a, scope) : not(toExpr(literal === a ? b : a, scope)))
                : compared("==");
            return op === "==" ? equal : not(equal);
        }
        // Order comparisons share one atom so `>=` is seen as the opposite of `<`.
        if (op === "<") return compared("<");
        if (op === ">=") return not(compared("<"));
        if (op === ">") return compared(">");
        if (op === "<=") return not(compared(">"));
        return UNKNOWN;
    }
    if (!faithful(node)) return UNKNOWN;
    if (node.name === "NameExpr") {
        const name = simpleName(node);
        const bound = name ? scope.get(name) : undefined;
        return bound ?? (name ? atom(name) : UNKNOWN);
    }
    if (node.name === "FieldAccessExpr" && node.children[0]?.name === "ThisExpr") {
        return scope.get("this." + simpleName(node)) ?? atom(renderWithin(node, MAX_ATOM));
    }
    return node.name === "MethodCallExpr" || node.name === "FieldAccessExpr" ? atom(renderWithin(node, MAX_ATOM)) : UNKNOWN;
}

/** Local or field name written by this node, if any. */
function writtenName(node: ShapeNode): string | undefined {
    if (node.name !== "AssignExpr" && !(node.name === "UnaryExpr" && /^(\+\+|--)$/.test(node.detail ?? ""))) return undefined;
    const target = node.children[0];
    if (target?.name === "NameExpr") return simpleName(target);
    return target?.name === "FieldAccessExpr" && target.children[0]?.name === "ThisExpr" ? "this." + simpleName(target) : undefined;
}
function writes(node: ShapeNode, into = new Set<string>()): Set<string> {
    const name = writtenName(node);
    if (name) into.add(name);
    node.children.forEach(child => writes(child, into));
    return into;
}
function setName(scope: Scope, name: string, value: Expr): void {
    scope.assign(name, value);
    // A field may be written as `this.x` and read as `x`, or the reverse; a same-named parameter
    // cannot be told apart here, so the other spelling becomes unknown.
    scope.assign(name.startsWith("this.") ? name.slice(5) : "this." + name, UNKNOWN);
}
function forget(scope: Scope, names: Iterable<string>): void {
    for (const name of names) setName(scope, name, UNKNOWN);
}
function contains(node: ShapeNode, names: Set<string>): boolean {
    // A return inside a lambda or anonymous class does not leave this method.
    if (node.name === "LambdaExpr" || node.name === "MethodDeclaration") return false;
    return names.has(node.name) || node.children.some(child => contains(child, names));
}
const LEAVES = new Set(["ReturnStmt", "ThrowStmt"]);

class Walker {
    readonly reach = new Map<string, Expr>();

    private calls(node: ShapeNode, pc: Expr, scope: Scope): void {
        if (node.name === "LambdaExpr" || node.name === "MethodDeclaration") {
            node.children.forEach(child => this.calls(child, UNKNOWN, scope));
            return;
        }
        if (node.name === "BinaryExpr" && (node.detail === "&&" || node.detail === "||")) {
            const left = toExpr(node.children[0], scope);
            if (node.children[0]) this.calls(node.children[0], pc, scope);
            if (node.children[1]) this.calls(node.children[1], and(pc, node.detail === "&&" ? left : not(left)), scope);
            return;
        }
        if (node.name === "ConditionalExpr") {
            const c = toExpr(node.children[0], scope);
            if (node.children[0]) this.calls(node.children[0], pc, scope);
            if (node.children[1]) this.calls(node.children[1], and(pc, c), scope);
            if (node.children[2]) this.calls(node.children[2], and(pc, not(c)), scope);
            return;
        }
        if (node.name === "MethodCallExpr") {
            const label = callLabel(node);
            this.reach.set(label, or(this.reach.get(label) ?? FALSE, pc));
        }
        node.children.forEach(child => this.calls(child, pc, scope));
    }

    /** Returns the condition under which control continues after this statement. */
    statement(node: ShapeNode, pc: Expr, scope: Scope): Expr {
        switch (node.name) {
            case "BlockStmt": {
                let current = pc;
                for (const child of node.children) current = this.statement(child, current, scope);
                return current;
            }
            case "IfStmt": {
                const [condition, thenPart, elsePart] = node.children;
                if (!condition || !thenPart) return UNKNOWN;
                this.calls(condition, pc, scope);
                forget(scope, writes(condition));
                const c = toExpr(condition, scope);
                const onTrue = and(pc, c), onFalse = and(pc, not(c));
                const afterThen = this.statement(thenPart, onTrue, scope.copy());
                const afterElse = elsePart ? this.statement(elsePart, onFalse, scope.copy()) : onFalse;
                forget(scope, [...writes(thenPart), ...(elsePart ? writes(elsePart) : [])]);
                // Neither branch exits: continuing does not depend on this condition.
                return afterThen === onTrue && afterElse === onFalse ? pc : or(afterThen, afterElse);
            }
            case "ReturnStmt": case "ThrowStmt": case "BreakStmt": case "ContinueStmt": case "YieldStmt":
                this.calls(node, pc, scope);
                return FALSE;
            case "ForStmt": case "ForEachStmt": case "WhileStmt": case "DoStmt": {
                forget(scope, writes(node));
                const condition = node.name === "WhileStmt" ? node.children[0]
                    : node.name === "DoStmt" ? node.children[1] : undefined;
                const inside = node.name === "WhileStmt" ? and(pc, toExpr(condition, scope))
                    : node.name === "DoStmt" ? pc : and(pc, UNKNOWN);
                for (const child of node.children) {
                    if (child === condition) this.calls(child, pc, scope);
                    else if (/Stmt$/.test(child.name)) this.statement(child, inside, scope.copy());
                    else this.calls(child, node.name === "ForStmt" ? and(pc, UNKNOWN) : pc, scope);
                }
                return contains(node, LEAVES) ? and(pc, UNKNOWN) : pc;
            }
            case "TryStmt": {
                const written = writes(node);
                const blocks = node.children.filter(c => c.name === "BlockStmt");
                let after = pc;
                for (const child of node.children) {
                    if (child.name === "CatchClause") {
                        const handler = scope.copy();
                        forget(handler, written);
                        const body = child.children.find(c => c.name === "BlockStmt");
                        const entered = and(pc, UNKNOWN);
                        // A handler that falls through means execution may resume below the try.
                        if (body && this.statement(body, entered, handler) !== FALSE) after = or(after, entered);
                    } else if (child === blocks[0]) {
                        after = this.statement(child, pc, scope.copy());
                    } else if (child.name === "BlockStmt") {
                        const cleanup = scope.copy();
                        forget(cleanup, written);
                        if (this.statement(child, pc, cleanup) === FALSE) after = FALSE;
                    } else {
                        this.calls(child, pc, scope);
                    }
                }
                forget(scope, written);
                return after;
            }
            case "SynchronizedStmt": case "LabeledStmt": {
                let current = pc;
                for (const child of node.children) {
                    if (/Stmt$/.test(child.name)) current = this.statement(child, current, scope);
                    else this.calls(child, pc, scope);
                }
                // A labelled break can resume here from anywhere inside.
                return node.name === "LabeledStmt" && contains(node, new Set(["BreakStmt"])) ? and(pc, UNKNOWN) : current;
            }
            case "SwitchStmt": {
                forget(scope, writes(node));
                const [selector, ...entries] = node.children;
                if (selector) this.calls(selector, pc, scope);
                for (const entry of entries) {
                    let current = and(pc, UNKNOWN);
                    for (const child of entry.children) {
                        if (/Stmt$/.test(child.name)) current = this.statement(child, current, scope.copy());
                        else this.calls(child, and(pc, UNKNOWN), scope);
                    }
                }
                return contains(node, LEAVES) ? and(pc, UNKNOWN) : pc;
            }
            case "ExpressionStmt": {
                const expression = node.children[0];
                if (!expression) return pc;
                this.calls(expression, pc, scope);
                if (expression.name === "VariableDeclarationExpr") {
                    for (const d of expression.children.filter(c => c.name === "VariableDeclarator")) {
                        const nameIndex = d.children.findIndex(c => c.name === "SimpleName");
                        const name = d.children[nameIndex]?.detail, value = d.children[nameIndex + 1];
                        if (!name || !value) continue;
                        // Follow boolean-looking and primitive locals to what they were computed from.
                        if (isLogical(value) || (d.children[0]?.name === "PrimitiveType" &&
                            ["NameExpr", "MethodCallExpr", "FieldAccessExpr", "ConditionalExpr"].includes(value.name))) {
                            scope.declare(name, toExpr(value, scope));
                        }
                    }
                    return pc;
                }
                const written = writes(expression);
                const target = writtenName(expression);
                if (target && written.size === 1 && expression.name === "AssignExpr" && expression.detail === "=") {
                    setName(scope, target, toExpr(expression.children[1], scope));
                } else {
                    forget(scope, written);
                }
                return pc;
            }
            default:
                this.calls(node, pc, scope);
                forget(scope, writes(node));
                return pc;
        }
    }
}

/** Boolean-valued slots worth comparing even when no call's reachability changes. */
function booleanValues(root: ShapeNode): { slot: string; value: string }[] {
    const found: { slot: string; value: string }[] = [];
    const scope = new Scope();
    const record = (slot: string, node: ShapeNode | undefined, always = false) => {
        if (node && (always || isLogical(node))) found.push({ slot, value: formatExpr(toExpr(node, scope)) });
    };
    const visit = (node: ShapeNode) => {
        if (node.name === "IfStmt") record("if condition", node.children[0], true);
        else if (node.name === "WhileStmt") record("loop condition", node.children[0], true);
        else if (node.name === "DoStmt") record("loop condition", node.children[1], true);
        else if (node.name === "ReturnStmt") record("returned value", node.children[0]);
        else if (node.name === "VariableDeclarator") {
            const nameIndex = node.children.findIndex(c => c.name === "SimpleName");
            record("variable " + node.children[nameIndex]?.detail, node.children[nameIndex + 1]);
        } else if (node.name === "AssignExpr") {
            record("variable " + (writtenName(node) ?? "unknown target"), node.children[1]);
        } else if (node.name === "MethodCallExpr") {
            const nameIndex = node.children.findIndex(c => c.name === "SimpleName");
            node.children.slice(nameIndex + 1).forEach((arg, i) =>
                record("argument " + (i + 1) + " of " + callLabel(node), arg));
        }
        node.children.forEach(visit);
    };
    visit(root);
    return found;
}

/** Bounded facts stored with a decision's baseline, so later versions can be compared to it. */
export function logicFacts(shape: string[] | undefined, complete: boolean | undefined): string[] {
    if (!shape?.length) return [];
    const root = complete === true ? parseShape(shape) : undefined;
    if (!root) return [LOGIC_PREFIX + "incomplete"];
    const walker = new Walker();
    walker.statement(root.children[0], TRUE, new Scope());
    // A silently dropped call would hide its guard, so exceeding the bound means no coverage.
    if (walker.reach.size > MAX_REACH) return [LOGIC_PREFIX + "incomplete"];
    const fact = (label: string, name: string, value: string) => {
        const text = label + name + " · " + value;
        return text.length <= MAX_FACT ? text : label + name + " · unknown";
    };
    const values = booleanValues(root).map(v => fact("Boolean value: ", v.slot, v.value));
    return [
        ...[...walker.reach].map(([call, e]) => fact("Reach condition: ", call, formatExpr(e))),
        ...(values.length <= MAX_VALUES ? values : [VALUES_OMITTED]),
        LOGIC_COMPLETE
    ].filter(text => text.length <= MAX_FACT);
}

export const isLogicFact = (text: string) =>
    text.startsWith("Reach condition: ") || text.startsWith("Boolean value");

/**
 * Baselines saved before these facts existed still hold the syntax they are derived from.
 * Rebuild them only when that syntax is provably whole.
 */
export function withLogicFacts(facts: string[]): string[] {
    if (facts.some(text => text.startsWith(LOGIC_PREFIX))) return facts;
    const shape = storedShape(facts);
    return shape ? [...facts, ...logicFacts(shape, true)] : facts;
}

/** The syntax shape held in bounded facts, or undefined when it may have been cut. */
export function storedShape(facts: string[]): string[] | undefined {
    if (!facts.includes(CONTEXT_COMPLETE)) return undefined;
    const shape = facts.flatMap(text => { const m = /^Syntax \d+: (.+)$/.exec(text); return m ? [m[1]] : []; });
    return !shape.length || shape.length >= STORED_SYNTAX || shape.some(line => line.length >= 140) ? undefined : shape;
}

function collect(facts: string[], pattern: RegExp): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const text of facts) {
        const m = pattern.exec(text);
        if (m) out.set(m[1], [...(out.get(m[1]) ?? []), m[2]]);
    }
    return out;
}

/** Calls and their reach conditions in each version, for calls observed in both. */
export interface ReachPair { call: string; before: Expr; after: Expr; textChanged: boolean }
export interface ValueChange { slot: string; before?: string; after?: string; text: string }
export interface LogicDelta { reach: ReachPair[]; values: ValueChange[] }

/** Undefined when either version lacks complete logic facts: that is missing coverage, not a change. */
export function compareLogic(baseline: string[], current: string[]): LogicDelta | undefined {
    if (!baseline.includes(LOGIC_COMPLETE) || !current.includes(LOGIC_COMPLETE)) return undefined;
    const rb = collect(baseline, REACH), ra = collect(current, REACH);
    const reach = [...ra].filter(([call]) => rb.has(call)).map(([call, [after]]) => ({
        call, before: parseExpr(rb.get(call)![0]), after: parseExpr(after), textChanged: rb.get(call)![0] !== after
    }));
    const values: ValueChange[] = [];
    if (!baseline.includes(VALUES_OMITTED) && !current.includes(VALUES_OMITTED)) {
        const vb = collect(baseline, VALUE), va = collect(current, VALUE);
        for (const slot of new Set([...vb.keys(), ...va.keys()])) {
            // Cancel out values present in both versions; position in the method is irrelevant.
            const before = [...(vb.get(slot) ?? [])], after: string[] = [];
            for (const value of va.get(slot) ?? []) {
                const i = before.findIndex(old => old === value ||
                    compareExpr(parseExpr(old), parseExpr(value)).outcome === "same");
                if (i >= 0) before.splice(i, 1); else after.push(value);
            }
            if (!before.length && !after.length) continue;
            const x = before.join(" | ") || undefined, y = after.join(" | ") || undefined;
            values.push({ slot, before: x, after: y, text: x && y ? `Boolean value changed: ${slot}: ${x} → ${y}`
                : y ? `Boolean value introduced: ${slot}: ${y}` : `Boolean value no longer present: ${slot}: ${x}` });
        }
    }
    return { reach, values };
}
