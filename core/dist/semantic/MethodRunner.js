/**
 * Runs a method's recorded syntax tree on example values, inside the sandbox engine. This is how a
 * generated analysis can test a business rule: give the old and the new version the same inputs and
 * compare what they return, throw and call. No project code is executed; it interprets the recorded tree.
 *
 * A value nobody supplied stays a symbol ("order.getOwner()"). When the method must decide on one,
 * the run is undecided and says which value it needs, instead of assuming something.
 * Numbers and texts have their real value. A text is a constant written with its quotes. Values the
 * analyzer hid, or an older decision lacks, are the symbols number1, text1, ... in the order they appear.
 */
export const METHOD_RUNNER = String.raw `
const __NUMBERS = [100, 20, 5, 1, 0, 250, 3, 50, 0.5, 1000, 10, -5];
const __undecided = why => { throw {__undecided: why}; };
const __isSym = v => v !== null && typeof v === "object" && "sym" in v;
const __isConst = v => v !== null && typeof v === "object" && "constant" in v;
const __round = n => Number.isInteger(n) ? n : Number(n.toFixed(6));
const __isText = v => typeof v === "string" && /^(["']).*\1$/s.test(v);
const __textOf = v => __isConst(v) && __isText(v.constant) ? v.constant.slice(1, -1) : undefined;
const __text = value => ({constant: '"' + value + '"'});
const __constantName = text => /^(?:[A-Z][\w$]*\.)+[A-Z][A-Z0-9_]*$/.test(text);

const __runner = (methods, given, choose) => {
    // In values given by an analysis, "alice" is a text; "Status.NEW" and a name standing for itself are not.
    // A number written as text ("100") is meant as the number.
    const plain = (k, v) => !choose && typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) :
        !choose && (v === "true" || v === "false") ? v === "true" : !choose && typeof v === "string" && !__constantName(v) && !__isText(v) && v !== k ? __text(v) : v;
    const known = new Map(Object.entries(given || {}).map(([k, v]) => [k.replace(/\s+/g, ""), plain(k, v)]));
    const asked = new Map();
    let steps = 0, imprecise = false;
    const key = text => text.replace(/\s+/g, "");
    const fromInput = v => typeof v === "string" ? __constantName(v) || __isText(v) ? {constant: v} : {sym: v, present: true} : v;
    const show = v => {
        if (v === undefined) return "nothing";
        if (v === null || typeof v === "boolean") return String(v);
        if (typeof v === "number") return String(__round(v));
        if (__isConst(v)) return v.constant;
        if (v.made) return "new " + v.made + "(" + v.args.map(a => show(settle(a))).join(", ") + ")";
        return v.sym;
    };
    const settle = v => __isSym(v) && known.has(key(v.sym)) ? fromInput(known.get(key(v.sym))) : v;
    /** The value of a symbol when the method depends on it. */
    const force = (v, kind, other) => {
        v = settle(v);
        if (!__isSym(v)) return v;
        if (v.present && kind === "nullness") return v;
        asked.set(v.sym, kind);
        const chosen = choose ? choose(v.sym, kind, other) : undefined;
        if (chosen === undefined) __undecided("needs a value for " + v.sym);
        known.set(key(v.sym), chosen);
        return fromInput(chosen);
    };
    const bool = v => { v = force(v, "boolean"); if (typeof v !== "boolean") __undecided("a condition is not a boolean"); return v; };
    const equal = (a, b) => {
        a = settle(a); b = settle(b);
        if (show(a) === show(b)) return true;
        for (const [x, y] of [[a, b], [b, a]]) {
            if (__isSym(x) && !__isSym(y) && !(y && y.made)) {
                const kind = y === null ? "nullness" : __isConst(y) ? "constant" : typeof y;
                const value = force(x, kind, y);
                return y === null ? value === null : typeof y === "number" && typeof value === "number" ? Math.abs(value - y) < 1e-9 : show(value) === show(y);
            }
        }
        // The code compares a text with it, so a number given for it was one after all.
        for (const [x, y] of [[a, b], [b, a]]) if (typeof x === "number" && __textOf(y) !== undefined) return String(x) === __textOf(y);
        if (__isSym(a) || __isSym(b)) return bool({sym: [show(a), show(b)].sort().join(" equals ")});
        return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-9 : false;
    };
    const isText = v => __textOf(v) !== undefined || __isSym(v) && /^text\d+$|^\((?:text\d+|"[^"]*") \+/.test(v.sym);
    const arithmetic = (op, a, b) => {
        a = settle(a); b = settle(b);
        const plainText = v => __textOf(v) ?? (typeof v === "number" || typeof v === "boolean" ? show(v) : undefined);
        if (op === "+" && (isText(a) || isText(b)) && plainText(a) !== undefined && plainText(b) !== undefined) return __text(plainText(a) + plainText(b));
        if (op === "+" && (isText(a) || isText(b))) return {sym: "(" + show(a) + " + " + show(b) + ")"};
        if (choose) { a = force(a, "number"); b = force(b, "number"); }
        const needs = [a, b].flatMap(v => typeof v === "number" ? [] : v && v.needs || [show(v)]);
        if (needs.length) return {needs, sym: "(" + show(a) + " " + op + " " + show(b) + ")"};
        if (op === "/" || op === "%") { imprecise = true; if (b === 0) __undecided("division by zero"); }
        return op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b;
    };
    const compare = (op, a, b) => {
        a = force(a, "number"); b = force(b, "number");
        if (typeof a !== "number" || typeof b !== "number") __undecided("a comparison is not between numbers");
        return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b;
    };
    const DECIMAL = {add: "+", subtract: "-", multiply: "*", divide: "/", plus: "+", minus: "-"};

    const execute = (tree, scope, calls, depth, literals) => {
        const assign = (target, value) => {
            const name = code(target).replace(/^this\./, "");
            if (!scope.has(name)) calls.push(name + " = " + show(settle(value)));
            scope.set(name, value);
            return value;
        };
        const call = node => {
            const at = node.children.findIndex(c => c.type === "SimpleName"), name = node.children[at].text;
            const target = at > 0 ? node.children[at - 1] : null, own = !target || target.type === "ThisExpr";
            const receiver = own ? undefined : settle(evaluate(target));
            const args = node.children.slice(at + 1).map(evaluate);
            const written = code(node), owner = own ? "" : show(receiver) + ".";
            const text = owner + name + "(" + args.map(a => show(settle(a))).join(", ") + ")";
            for (const candidate of [text, written]) if (known.has(key(candidate))) return fromInput(known.get(key(candidate)));
            if (args.length === 1 && name === "equals") return equal(receiver, args[0]);
            const ownText = __textOf(receiver), texts = args.map(a => __textOf(settle(a)));
            if (ownText !== undefined && __TEXT_METHODS[name] && texts.every(t => t !== undefined)) {
                const result = __TEXT_METHODS[name](ownText, ...texts);
                return typeof result === "string" ? __text(result) : result;
            }
            if (target && ["BigDecimal", "BigInteger", "Integer", "Long", "Double"].includes(code(target)) && name === "valueOf" && args.length === 1 && typeof settle(args[0]) === "number") return settle(args[0]);
            if (target && code(target) === "Math" && ["max", "min", "abs"].includes(name)) {
                const values = args.map(a => choose ? force(a, "number") : settle(a));
                return values.every(v => typeof v === "number") ? Math[name](...values) : {sym: text};
            }
            if (args.length === 1 && DECIMAL[name] && (typeof receiver === "number" || typeof settle(args[0]) === "number" || choose && __isSym(receiver) && !/^this\b/.test(receiver.sym) && name !== "add")) {
                return arithmetic(DECIMAL[name], receiver, args[0]);
            }
            if (args.length === 1 && name === "compareTo") {
                const difference = arithmetic("-", receiver, args[0]);
                return typeof difference === "number" ? Math.sign(difference) : difference;
            }
            if (args.length === 1 && ["max", "min"].includes(name) && typeof receiver === "number") {
                const other = force(args[0], "number");
                return typeof other === "number" ? Math[name](receiver, other) : {sym: text};
            }
            const accessor = !args.length && /^(get|is|has)[A-Z]/.test(name);
            if (accessor) return {sym: text};
            if (/^set[A-Z]/.test(name) && args.length === 1) {
                calls.push(text);
                for (const prefix of ["get", "is"]) known.set(key(owner + prefix + name.slice(3) + "()"), args[0]);
                return {sym: text};
            }
            // A helper is followed only when its name and argument count fit exactly one project method.
            const fits = methods.filter(m => m.tree && m.parameters && m.name === name && m.parameters.length === args.length &&
                (!own || !scope.owner || m.owner === scope.owner));
            if (fits.length === 1 && depth < 4) {
                const inner = new Map(fits[0].parameters.map((p, i) => [p, args[i]]));
                inner.owner = fits[0].owner;
                inner.constants = fits[0].constants;
                return execute(fits[0].tree, inner, calls, depth + 1, fits[0].name + ".");
            }
            // Reading a value (response.items()) is not an action; the same call as a statement is.
            if (args.length || !target || node.parent.type === "ExpressionStmt") calls.push(text);
            return {sym: text};
        };
        const evaluate = node => {
            if (++steps > 20000) __undecided("the run is too long");
            const c = node.children;
            switch (node.type) {
                case "BooleanLiteralExpr": return node.text === "true";
                case "NullLiteralExpr": return null;
                case "IntegerLiteralExpr": case "LongLiteralExpr": case "DoubleLiteralExpr":
                    return node.text ? Number(node.text) : settle({sym: literals + "number" + node.ordinal});
                case "StringLiteralExpr": case "CharLiteralExpr": case "TextBlockLiteralExpr": return node.text ? {constant: node.text} : {sym: "text" + node.ordinal};
                case "EnclosedExpr": return evaluate(c[0]);
                case "CastExpr": imprecise = true; return evaluate(c[c.length - 1]);
                case "ThisExpr": return {sym: "this", present: true};
                case "NameExpr": case "FieldAccessExpr": {
                    const text = code(node), name = text.replace(/^this\./, "");
                    if (scope.has(name)) return settle(scope.get(name));
                    if (known.has(key(name))) return fromInput(known.get(key(name)));
                    const declared = (scope.constants || {})[name];
                    if (declared !== undefined) return __isText(declared) ? {constant: declared} : Number(declared);
                    if (node.type === "FieldAccessExpr" && !__constantName(text) && c[0].type !== "ThisExpr") {
                        return settle({sym: show(settle(evaluate(c[0]))) + "." + c[1].text});
                    }
                    return __constantName(text) ? {constant: text} : {sym: name};
                }
                case "UnaryExpr": {
                    if (node.text === "!") return !bool(evaluate(c[0]));
                    const value = evaluate(c[0]);
                    if (node.text === "-") return arithmetic("-", 0, value);
                    if (node.text === "++" || node.text === "--") {
                        // The tree does not say whether the operator stands before or after the name.
                        if (node.parent.type !== "ExpressionStmt" && node.parent.type !== "ForStmt") imprecise = true;
                        return assign(c[0], arithmetic(node.text[0], value, 1));
                    }
                    return value;
                }
                case "BinaryExpr": {
                    if (node.text === "&&") return bool(evaluate(c[0])) && bool(evaluate(c[1]));
                    if (node.text === "||") return bool(evaluate(c[0])) || bool(evaluate(c[1]));
                    const a = evaluate(c[0]), b = evaluate(c[1]);
                    if (node.text === "==") return equal(a, b);
                    if (node.text === "!=") return !equal(a, b);
                    if (["<", ">", "<=", ">="].includes(node.text)) return compare(node.text, a, b);
                    if (["+", "-", "*", "/", "%"].includes(node.text)) return arithmetic(node.text, a, b);
                    return __undecided("operator " + node.text + " is not supported");
                }
                case "ConditionalExpr": return evaluate(bool(evaluate(c[0])) ? c[1] : c[2]);
                case "AssignExpr": {
                    const value = evaluate(c[1]);
                    return assign(c[0], node.text === "=" ? value : arithmetic(node.text[0], evaluate(c[0]), value));
                }
                case "VariableDeclarationExpr": c.filter(v => v.type === "VariableDeclarator").forEach(evaluate); return undefined;
                case "VariableDeclarator": {
                    const at = c.findIndex(x => x.type === "SimpleName");
                    scope.set(c[at].text, c[at + 1] ? evaluate(c[at + 1]) : undefined);
                    return undefined;
                }
                case "MethodCallExpr": return settle(call(node));
                case "ObjectCreationExpr": {
                    const type = c.find(x => /Type$/.test(x.type));
                    const made = {made: names(type)[0] || "object", args: c.slice(c.indexOf(type) + 1).map(evaluate)};
                    const only = made.args.length === 1 && /^Big(Decimal|Integer)$/.test(made.made) ? settle(made.args[0]) : undefined;
                    return typeof only === "number" ? only : made;
                }
                default: return {sym: code(node)};
            }
        };
        const loop = (condition, body, update) => {
            for (let turn = 0; condition(); turn++) {
                if (turn >= 30) __undecided("a loop ran too long");
                try { run(body); } catch (stop) { if (stop === __BREAK) break; if (stop !== __CONTINUE) throw stop; }
                update();
            }
        };
        const run = node => {
            const c = node.children;
            switch (node.type) {
                case "BlockStmt": c.forEach(run); return;
                case "ExpressionStmt": evaluate(c[0]); return;
                case "ReturnStmt": throw {__returned: c.length ? settle(evaluate(c[0])) : undefined};
                case "ThrowStmt": { const made = evaluate(c[0]); throw {__threw: made && made.made || show(made)}; }
                case "IfStmt": if (bool(evaluate(c[0]))) run(c[1]); else if (c[2]) run(c[2]); return;
                case "WhileStmt": loop(() => bool(evaluate(c[0])), c[1], () => {}); return;
                case "DoStmt": { let first = true; loop(() => first ? !(first = false) : bool(evaluate(c[1])), c[0], () => {}); return; }
                case "ForEachStmt": {
                    // One example element: enough to see what is done with each of them.
                    evaluate(c[1]);
                    const name = nodes(c[0], "SimpleName").pop().text;
                    scope.set(name, {sym: name, present: true});
                    try { run(c[2]); } catch (stop) { if (stop !== __BREAK && stop !== __CONTINUE) throw stop; }
                    return;
                }
                case "BreakStmt": throw __BREAK;
                case "ContinueStmt": throw __CONTINUE;
                case "TryStmt": {
                    const blocks = c.filter(x => x.type === "BlockStmt");
                    c.filter(x => x.type === "VariableDeclarationExpr").forEach(evaluate);
                    try { run(blocks[0]); }
                    catch (stop) {
                        if (stop && "__threw" in Object(stop) && c.some(x => x.type === "CatchClause")) __undecided("a catch block may apply");
                        throw stop;
                    } finally { if (blocks[1]) run(blocks[1]); }
                    return;
                }
                case "EmptyStmt": case "AssertStmt": return;
                default: __undecided(node.type + " is not supported");
            }
        };
        try { run(tree); return undefined; }
        catch (stop) { if (stop && "__returned" in Object(stop)) return stop.__returned; throw stop; }
    };
    return {known, asked, show, settle, start: (method, extra) => {
        const calls = [], out = {returned: undefined, threw: null, calls, undecided: null};
        if (!method || !method.tree) { out.undecided = "the code of this method is not available"; return out; }
        const scope = new Map(); scope.owner = method.owner || String(method.symbol || "").split("#")[0]; scope.constants = method.constants;
        let value;
        try { value = execute(method.tree, scope, calls, 0, ""); }
        catch (stop) {
            if (stop && "__threw" in Object(stop)) out.threw = stop.__threw;
            else if (stop && "__undecided" in Object(stop)) out.undecided = stop.__undecided;
            else if (stop instanceof Error) out.undecided = "could not be interpreted: " + stop.message;
            else throw stop;
        }
        out.value = value;
        out.returned = typeof value === "number" ? __round(value) : typeof value === "boolean" || value === null ? value : !choose && __textOf(value) !== undefined ? __textOf(value) : value === undefined ? undefined : show(value);
        out.imprecise = imprecise;
        return out;
    }};
};
const __TEXT_METHODS = {isEmpty: t => t === "", isBlank: t => !t.trim(), length: t => t.length, trim: t => t.trim(), toUpperCase: t => t.toUpperCase(),
    toLowerCase: t => t.toLowerCase(), startsWith: (t, x) => t.startsWith(x), endsWith: (t, x) => t.endsWith(x), contains: (t, x) => t.includes(x),
    equalsIgnoreCase: (t, x) => t.toLowerCase() === x.toLowerCase()};
const __BREAK = {}, __CONTINUE = {};

/** Inputs on which an analysis ran each version to a result. */
const __tested = new Map();
const __testSummary = () => {
    const both = [...__tested].filter(([, t]) => t.before && t.after);
    const different = both.filter(([, t]) => JSON.stringify(t.before) !== JSON.stringify(t.after));
    return {inputs: both.length, different: different.length, examples: different.slice(0, 40).map(([inputs, t]) => ({inputs: JSON.parse(inputs).map(([k, v]) => [k, String(v)]), ...t}))};
};

/** Documented to the model: one method, the given values, nothing assumed. */
const run = (method, values) => {
    const out = __runner(__projectMethods, values).start(method), {threw, calls} = out;
    let {returned, undecided} = out;
    // "(price - 5)" compares as false with everything, which would look like a rule that holds.
    if (!undecided && out.value && out.value.needs) { undecided = "needs a value for " + [...new Set(out.value.needs)].join(", "); returned = undefined; }
    const version = method === __data.before ? "before" : method === __data.after ? "after" : null;
    const show = v => typeof v === "object" ? JSON.stringify(v) : String(v);
    if (version && !undecided) {
        const inputs = JSON.stringify(Object.entries(values || {}).sort());
        __tested.set(inputs, {...__tested.get(inputs), [version]: {returned: returned === undefined ? "nothing" : show(returned), threw, calls: calls.slice(0, 4)}});
    }
    return {returned, threw, calls, undecided};
};

/** Same example inputs for both versions. Values are chosen the first time either version depends on them. */
const __compareVersions = (before, after, rounds) => {
    const literalCount = tree => nodes(tree).filter(n => /^(Integer|Long|Double)LiteralExpr$/.test(n.type)).length;
    const constants = [...new Set([before, after, ...__projectMethods.slice(0, 40)].flatMap(m => nodes(m && m.tree, "FieldAccessExpr").map(code)).filter(__constantName))];
    const written = m => nodes(m.tree).filter(n => /LiteralExpr$/.test(n.type) && n.type !== "BooleanLiteralExpr" && n.text).map(n => n.text).concat(Object.values(m.constants || {}));
    const all = [...new Set([...written(before), ...written(after)])], texts = all.filter(__isText);
    // A limit that moved from 20 to 30 only shows on inputs at, beside and between the two.
    const limits = all.filter(v => !__isText(v)).map(Number).filter(Number.isFinite).sort((x, y) => x - y).slice(0, 12);
    const near = [...new Set(limits.flatMap((n, i) => [n, n + 1, n - 1, ...(i ? [Math.floor((n + limits[i - 1]) / 2)] : [])]))];
    const sameLiterals = literalCount(before.tree) === literalCount(after.tree);
    let seed = 7;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const tally = {same: 0, changed: 0, expression: 0, undecided: 0, imprecise: false, hidden: false, inputs: {}, reason: null, example: null};
    for (let round = 0; round < rounds; round++) {
        const values = new Map();
        const choose = (name, kind, other) => {
            if (/number\d+$/.test(name)) { tally.hidden = true; if (!sameLiterals) return undefined; }
            // Chosen as "present" for a null check; a comparison needs to know what it is.
            if (!values.has(name) || values.get(name) === name && kind !== "nullness") {
                const owner = kind === "constant" ? other.constant.replace(/[^.]*$/, "") : "";
                const pool = kind === "boolean" ? [true, false] : kind === "number" ? near.length && random(2) ? near : __NUMBERS : kind === "nullness" ? [null, name]
                    : kind === "constant" && __isText(other.constant) ? [other.constant, ...texts, '"another text"']
                    : kind === "constant" ? [other.constant, ...constants.filter(c => c.startsWith(owner)), owner + "ANOTHER_VALUE"] : undefined;
                if (!pool) return undefined;
                values.set(name, pool[kind === "number" && round === 0 && pool === __NUMBERS ? values.size % 6 : random(pool.length)]);
            }
            return values.get(name);
        };
        const outcomes = [before, after].map(m => {
            // Values set by one version must not leak into the other; chosen inputs must be shared.
            const runner = __runner(__projectMethods, Object.fromEntries(values), choose);
            const out = runner.start(m);
            runner.asked.forEach((kind, name) => { tally.inputs[name] = kind; });
            tally.imprecise = tally.imprecise || out.imprecise;
            const result = out.threw ? "throws " + out.threw : "returns " + runner.show(runner.settle(out.value));
            const concrete = v => v === undefined || v === null || typeof v !== "object" || "constant" in v;
            return {...out, result, concrete: Boolean(out.threw) || concrete(out.value)};
        });
        const [a, b] = outcomes;
        if (a.undecided || b.undecided) { tally.undecided++; tally.reason = tally.reason || a.undecided || b.undecided; continue; }
        const callNames = o => o.calls.map(c => c.replace(/[(=].*$/s, "").trim()).join();
        const resultChanged = a.result !== b.result && (a.concrete && b.concrete || Boolean(a.threw) !== Boolean(b.threw));
        const callsChanged = callNames(a) !== callNames(b);
        const kind = resultChanged || callsChanged ? "changed" : a.result !== b.result || a.calls.join() !== b.calls.join() ? "expression" : "same";
        tally[kind]++;
        if (kind === "same") continue;
        const rank = (resultChanged ? 0 : callsChanged ? 100 : 200) + values.size;
        if (!tally.example || rank < tally.example.rank) {
            const describe = o => [o.result === "returns nothing" ? null : o.result, a.calls.join() === b.calls.join() ? null
                : o.calls.length ? "calls " + o.calls.slice(0, 4).join(", then ") : "makes no calls"].filter(Boolean).join(" and ");
            tally.example = {rank, resultChanged, callsChanged, before: describe(a), after: describe(b),
                inputs: [...values].map(([k, v]) => k + " = " + (v === k ? "present" : String(v)))};
        }
    }
    return tally;
};
`;
