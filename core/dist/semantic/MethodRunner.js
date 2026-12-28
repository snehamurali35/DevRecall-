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

/** Which ways each condition went, and how the two sides of each number comparison lay, in every tree that ran. */
const __seen = new Map(), __ran = new Set();
const __note = (node, what) => { if (!__seen.has(node)) __seen.set(node, new Set()); __seen.get(node).add(what); };
const __PLAIN = /^(?:(?:Block|Expression|Return|Throw|If|Empty)Stmt|(?:Boolean|Null|Integer|Long|Double|String|Char)LiteralExpr|(?:Enclosed|This|Name|FieldAccess|Unary|Binary|Conditional|Assign|VariableDeclaration|MethodCall|ObjectCreation)Expr|VariableDeclarator|SimpleName|Name|\w*Type)$/;
/**
 * True when the examples left nothing untried: every condition was true and false, every number was below, at and above what it
 * is compared with, and the code has no loop or other construct of which one example shows only a part.
 */
const __everythingTried = (before, after) => {
    const trees = [...__ran];
    const quiet = m => new Set(calls(m.tree).filter(c => !c.args.length && c.node.parent.type !== "ExpressionStmt" && !/^(?:get|is|has)[A-Z]/.test(c.name) &&
        !__projectMethods.some(p => p.tree && p.name === c.name)).map(c => c.target + "." + c.name));
    const [a, b] = [quiet(before), quiet(after)];
    if ([...a].some(c => !b.has(c)) || [...b].some(c => !a.has(c))) return false;
    return trees.length > 0 && trees.every(tree => nodes(tree).every(node => {
        if (!__PLAIN.test(node.type)) return false;
        const c = node.children, both = n => __seen.has(n) && __seen.get(n).has(true) && __seen.get(n).has(false);
        if (node.type === "IfStmt" || node.type === "ConditionalExpr" || node.type === "UnaryExpr" && node.text === "!") return both(c[0]);
        if (node.type !== "BinaryExpr") return true;
        if (node.text === "&&" || node.text === "||") return both(c[0]) && both(c[1]);
        return !/^(?:[<>]=?)$/.test(node.text) || [-1, 0, 1].every(side => __seen.has(node) && __seen.get(node).has(side));
    }));
};

const __runner = (methods, given, choose) => {
    // In values given by an analysis, "alice" is a text; "Status.NEW" and a name standing for itself are not.
    // A number written as text ("100") is meant as the number.
    const plain = (k, v) => !choose && typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) :
        !choose && (v === "true" || v === "false") ? v === "true" : !choose && typeof v === "string" && !__constantName(v) && !__isText(v) && v !== k ? __text(v) : v;
    const known = new Map(Object.entries(given || {}).map(([k, v]) => [k.replace(/\s+/g, ""), plain(k, v)]));
    const asked = new Map(), stored = new Map();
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
    // An analysis that gives {available: 100} means item.getAvailable().
    const property = name => { const m = !choose && /\.(?:get|is|has)([A-Z]\w*)\(\)$/.exec(name); return m ? m[1][0].toLowerCase() + m[1].slice(1) : undefined; };
    const nameOf = name => known.has(key(name)) || !known.has(property(name)) ? key(name) : property(name);
    const settle = v => __isSym(v) && known.has(nameOf(v.sym)) ? fromInput(known.get(nameOf(v.sym))) : v;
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
        // "Is it the same person?" needs a value for both sides, so that a rule can name them.
        if (choose && [a, b].every(v => __isSym(v) && !v.made && !v.needs && __textual(methods, v.sym))) return show(force(a, "text")) === show(force(b, "text"));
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
    const compare = (op, a, b, node) => {
        a = force(a, "number"); b = force(b, "number");
        if (typeof a !== "number" || typeof b !== "number") __undecided("a comparison is not between numbers");
        __note(node, Math.sign(a - b));
        return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b;
    };
    const DECIMAL = {add: "+", subtract: "-", multiply: "*", divide: "/", plus: "+", minus: "-"};

    const execute = (tree, scope, calls, depth, literals) => {
        __ran.add(tree);
        const test = node => { const value = bool(evaluate(node)); __note(node, value); return value; };
        const assign = (target, value) => {
            const name = code(target).replace(/^this\./, "");
            if (!scope.has(name) || stored.has(name)) { calls.push(name + " = " + show(settle(value))); stored.set(name, value); }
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
            // Base64.decode is not a method named decode of some project class.
            const type = target && /^[A-Z][\w$]*$/.test(code(target)) && !scope.has(code(target)) ? code(target) : undefined;
            const fits = methods.filter(m => m.tree && m.parameters && m.name === name && m.parameters.length === args.length &&
                (!own || !scope.owner || m.owner === scope.owner) && (!type || m.owner.split(".").pop() === type));
            for (const candidate of [text, written]) if (known.has(key(candidate))) {
                // The call happens, also when an earlier run already chose what it returns.
                if (fits.length !== 1 && !/^(?:equals|compareTo)$/.test(name) && (args.length || !target || node.parent.type === "ExpressionStmt")) calls.push(text);
                return fromInput(known.get(key(candidate)));
            }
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
                stored.set(key(owner + (typeof settle(args[0]) === "boolean" ? "is" : "get") + name.slice(3) + "()"), args[0]);
                return {sym: text};
            }
            // A helper is followed only when its name and argument count fit exactly one project method.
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
                    if (node.text === "!") return !test(c[0]);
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
                    if (node.text === "&&") return test(c[0]) && test(c[1]);
                    if (node.text === "||") return test(c[0]) || test(c[1]);
                    const a = evaluate(c[0]), b = evaluate(c[1]);
                    if (node.text === "==") return equal(a, b);
                    if (node.text === "!=") return !equal(a, b);
                    if (["<", ">", "<=", ">="].includes(node.text)) return compare(node.text, a, b, node);
                    if (["+", "-", "*", "/", "%"].includes(node.text)) return arithmetic(node.text, a, b);
                    return __undecided("operator " + node.text + " is not supported");
                }
                case "ConditionalExpr": return evaluate(test(c[0]) ? c[1] : c[2]);
                case "AssignExpr": {
                    const value = evaluate(c[1]);
                    return assign(c[0], node.text === "=" ? value : arithmetic(node.text[0], evaluate(c[0]), value));
                }
                case "VariableDeclarationExpr": c.filter(v => v.type === "VariableDeclarator").forEach(evaluate); return undefined;
                case "VariableDeclarator": {
                    const at = c.findIndex(x => x.type === "SimpleName");
                    scope.set(c[at].text, c[at + 1] ? evaluate(c[at + 1]) : undefined);
                    const made = scope.get(c[at].text);
                    if (made && made.made) __locals.set(c[at].text, new Set([...__locals.get(c[at].text) || [], show(made)]));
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
                case "IfStmt": if (test(c[0])) run(c[1]); else if (c[2]) run(c[2]); return;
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
    return {known, asked, stored, show, settle, force, start: (method, extra) => {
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
/** An accessor or parameter that is a text as far as the project shows. */
const __textual = (methods, name) => {
    if (!__simpleName(name)) return false;
    const accessor = /\.((?:get|is|has)[A-Z]\w*)\(\)$/.exec(name), types = [];
    for (const m of methods) {
        if (accessor) { if (m.name === accessor[1] && !(m.parameters || []).length) types.push(m.returnType); continue; }
        const at = (m.parameters || []).indexOf(name), all = (/\((.*)\)$/.exec(m.symbol) || ["", ""])[1].split(/,\s*/);
        if (at >= 0 && all.length === m.parameters.length) types.push(all[at]);
    }
    return (accessor || types.length) && types.every(t => /(?:^|\.)(?:String|UUID)$/.test(String(t)));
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

/** Models also write {item: {getAvailable: () => 100}} for "item.getAvailable()": 100. */
const __flat = (given, prefix = "") => Object.fromEntries(Object.entries(given || {}).flatMap(([k, v]) => {
    const name = prefix + k;
    if (typeof v === "function") return [[/\)$/.test(name) ? name : name + "()", v()]];
    return v && typeof v === "object" && !Array.isArray(v) ? Object.entries(__flat(v, name + ".")) : [[name, v]];
}));

/** Documented to the model: one method, the given values, nothing assumed. */
const run = (method, given) => {
    const values = __flat(given), runner = __runner(__projectMethods, values);
    const out = runner.start(method), {threw, calls} = out;
    let {returned, undecided} = out;
    // "(price - 5)" compares as false with everything, which would look like a rule that holds.
    if (!undecided && out.value && out.value.needs) { undecided = "needs a value for " + [...new Set(out.value.needs)].join(", "); returned = undefined; }
    const version = method === __data.before ? "before" : method === __data.after ? "after" : null;
    const show = v => typeof v === "object" ? JSON.stringify(v) : String(v);
    if (version && !undecided) {
        const inputs = JSON.stringify(Object.entries(values || {}).sort());
        __tested.set(inputs, {...__tested.get(inputs), [version]: {returned: returned === undefined ? "nothing" : show(returned), threw, calls: calls.slice(0, 4)}});
    }
    const state = Object.fromEntries([...runner.stored].map(([name, v]) => [name, __plainValue(runner.settle(v), runner.show)]));
    const start = Object.fromEntries(Object.entries(values).map(([name, v]) => [name.replace(/\s+/g, ""), v]));
    // A property the method left alone still has the value it was given.
    return {returned, threw, calls: __callList(calls), undecided, state: new Proxy(state, {get: (target, name) => name in target || typeof name !== "string" ? target[name] : start[name]})};
};

/** "bank.transfer" names the call bank.transfer(payment). */
const __arguments = call => {
    const parts = [""], open = call.indexOf("(");
    let depth = 0, quote = false;
    for (const c of call.slice(open + 1, -1)) {
        if (c === '"') quote = !quote;
        if (!quote) depth += /[([]/.test(c) ? 1 : /[)\]]/.test(c) ? -1 : 0;
        if (c === "," && !depth && !quote) parts.push(""); else parts[parts.length - 1] += c;
    }
    return parts.map(part => part.trim());
};
/** setText(text) names the call setText("hello"): a variable stands for the value it had. Values and constants must be equal. */
const __sameCall = (made, wanted) => {
    if (!/^[\w$.]+\(.+\)$/.test(wanted) || made.slice(0, made.indexOf("(")) !== wanted.slice(0, wanted.indexOf("("))) return false;
    const a = __arguments(made), b = __arguments(wanted);
    return a.length === b.length && a.every((value, i) => value === b[i] || /^(?:".*"|-?\d+(?:\.\d+)?|true|false|null)$/s.test(value) && /^[a-z]\w*(?:\.\w+(?:\(\))?)*$/.test(b[i]) && !/^(?:true|false|null)$/.test(b[i]));
};
/** "awards.add(x)" as written in the method is recorded as "new ArrayList().add(x)", because awards holds a new list. */
const __locals = new Map();
const __isCall = (made, wanted) => {
    if (__isExactly(made, wanted)) return true;
    const [, name, rest] = typeof wanted === "string" && /^([a-z_$][\w$]*)\.(.+)$/s.exec(wanted) || [];
    return [...__locals.get(name) || []].some(text => made.startsWith(text + ".") && __isExactly("local." + made.slice(text.length + 1), "local." + rest));
};
const __isExactly = (made, wanted) => made === wanted || typeof wanted === "string" && __sameCall(made, wanted) || typeof wanted === "string" && /^[\w$]+(?:\.[\w$]+)+(?:\(\))?$/.test(wanted) && made.startsWith(wanted.replace(/\(\)$/, "") + "(");
const __callList = made => {
    const list = [...made], define = (name, value) => Object.defineProperty(list, name, {value});
    define("includes", wanted => made.some(c => __isCall(c, wanted)));
    define("indexOf", wanted => made.findIndex(c => __isCall(c, wanted)));
    return list;
};
/** The first call comes before the second. A missing first call is no "before"; without the second there is nothing to precede. */
const __ordered = (made, first, second) => { const a = made.indexOf(first), b = made.indexOf(second); return b < 0 || a >= 0 && a < b; };
/** result.threw instanceof SomeException: only the name of what was thrown is known. */
const __instance = (value, type) => typeof value === "string" && (value === type || ["Error", "Exception", "RuntimeException", "Throwable"].includes(type));

/** Values worth trying: what the code compares with, and what lies beside it. */
const __literals = (versions, extra = []) => {
    const constants = [...new Set([...versions, ...__projectMethods.slice(0, 40)].flatMap(m => nodes(m && m.tree, "FieldAccessExpr").map(code)).filter(__constantName))];
    const written = m => nodes(m.tree).filter(n => /LiteralExpr$/.test(n.type) && n.type !== "BooleanLiteralExpr" && n.text).map(n => n.text).concat(Object.values(m.constants || {}));
    const all = [...new Set(versions.flatMap(written))], texts = all.filter(__isText);
    // A limit that moved from 20 to 30 only shows on inputs at, beside and between the two.
    const limits = [...new Set([...all.filter(v => !__isText(v)).map(Number), ...extra])].filter(Number.isFinite).sort((x, y) => x - y).slice(0, 12);
    const near = [...new Set(limits.flatMap((n, i) => [n, n + 1, n - 1, ...(i ? [Math.floor((n + limits[i - 1]) / 2)] : [])]))];
    return {constants, texts, near};
};
const __poolFor = ({constants, texts}, name, kind, other, numbers) => {
    const owner = kind === "constant" ? other.constant.replace(/[^.]*$/, "") : "";
    return kind === "boolean" ? [true, false] : kind === "number" ? numbers : kind === "nullness" ? [null, name]
        : kind === "text" ? ['"one"', '"two"', ...texts.slice(0, 2)]
        : kind === "constant" && __isText(other.constant) ? [other.constant, ...texts, '"another text"']
        : kind === "constant" ? [other.constant, ...constants.filter(c => c.startsWith(owner)), owner + "ANOTHER_VALUE"] : undefined;
};

/** Same example inputs for both versions. Values are chosen the first time either version depends on them. */
const __compareVersions = (before, after, rounds, limits = []) => {
    const obeys = (v, {op, n}) => op === ">=" ? v >= n : op === ">" ? v > n : op === "<" ? v < n : v <= n;
    const sides = new Map();
    const literalCount = tree => nodes(tree).filter(n => /^(Integer|Long|Double)LiteralExpr$/.test(n.type)).length;
    const literals = __literals([before, after], limits.map(l => l.n)), near = literals.near;
    const sameLiterals = literalCount(before.tree) === literalCount(after.tree);
    let seed = 7;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const tally = {same: 0, changed: 0, expression: 0, undecided: 0, imprecise: false, hidden: false, inputs: {}, reason: null, example: null, unaffected: [], tried: false, added: [], stopped: [], started: []};
    const added = new Set();
    let onlyAdded = true;
    for (let round = 0; round < rounds; round++) {
        const values = new Map();
        const choose = (name, kind, other) => {
            if (/number\d+$/.test(name)) { tally.hidden = true; if (!sameLiterals) return undefined; }
            // Chosen as "present" for a null check; a comparison needs to know what it is.
            if (!values.has(name) || values.get(name) === name && kind !== "nullness") {
                const pool = __poolFor(literals, name, kind, other, kind === "number" && near.length && random(2) ? near : __NUMBERS);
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
        if (kind !== "same") {
            // The recorded calls, unchanged and in order, with others in between?
            let next = 0;
            const extra = b.calls.filter(c => next < a.calls.length && c === a.calls[next] ? (next++, false) : true);
            if (a.result !== b.result || next < a.calls.length || !extra.length) onlyAdded = false; else extra.forEach(c => added.add(c));
        }
        const numbers = [...values].filter(([, v]) => typeof v === "number");
        // What one version does with these inputs and the other does not. Negative amounts seldom happen.
        if (kind === "changed" && !numbers.some(([, v]) => v < 0)) for (const [list, own, than] of [[tally.stopped, a, b], [tally.started, b, a]])
            for (const call of own.calls) if (!than.calls.includes(call) && list.length < 12 && !list.some(item => item.call === call)) list.push({call, inputs: __describeValues(values)});
        // "Orders of 50 or more": do the versions differ there, or only for the other orders?
        limits.forEach((limit, i) => numbers.forEach(([name, v]) => {
            const id = i + " " + name, side = sides.get(id) || {name, ...limit, inside: 0, insideChanged: 0, outsideChanged: 0, seenWhenChanged: 0, example: null};
            const inside = obeys(v, limit);
            if (inside) { side.inside++; if (kind !== "same") side.insideChanged++; else if (!side.example || values.size > side.example.size) side.example = {size: values.size, inputs: __describeValues(values), result: a.result}; }
            else if (kind !== "same") side.outsideChanged++;
            if (kind !== "same") side.seenWhenChanged++;
            sides.set(id, side);
        }));
        if (kind === "same") continue;
        // The clearest example has no odd negative amounts and lies where the requirement applies.
        const rank = (resultChanged ? 0 : callsChanged ? 1000 : 2000) + values.size + (numbers.some(([, v]) => v < 0) ? 500 : 0)
            - 20 * numbers.filter(([, v]) => limits.some(limit => obeys(v, limit))).length;
        if (!tally.example || rank < tally.example.rank) {
            const describe = o => [o.result === "returns nothing" ? null : o.result, a.calls.join() === b.calls.join() ? null
                : o.calls.length ? "calls " + o.calls.slice(0, 4).join(", then ") : "makes no calls"].filter(Boolean).join(" and ");
            tally.example = {rank, resultChanged, callsChanged, before: describe(a), after: describe(b),
                inputs: [...values].map(([k, v]) => k + " = " + (v === k ? "present" : String(v)))};
        }
    }
    const changes = tally.changed + tally.expression;
    if (changes && onlyAdded && !tally.undecided && !tally.hidden) tally.added = [...added].slice(0, 4);
    tally.tried = !changes && !tally.undecided && !tally.imprecise && !tally.hidden && __everythingTried(before, after);
    if (!tally.undecided && !tally.imprecise && !tally.hidden) tally.unaffected = [...sides.values()].filter(s => s.inside >= 10 && !s.insideChanged && s.outsideChanged && s.seenWhenChanged === changes);
    return tally;
};

/** Equal as money and quantities are: 0.1 + 0.2 is 0.3. */
const __same = (a, b) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a))
    : typeof a === "string" && typeof b === "string" ? a === b || /^[\w$.]+\(/.test(a) && __isCall(a, b) || /^[\w$.]+\(/.test(b) && __isCall(b, a) : (a ?? null) === (b ?? null);

/**
 * Runs the changed method and then, on the state it leaves, another method. Each round uses the same
 * inputs for every version. Names and values come from the code; the caller only looks at outcomes.
 */
const __simulator = (data, other, extra = []) => {
    const changed = __projectMethods.find(m => m.symbol === data.after.symbol) || {};
    const literals = __literals([data.before, data.after, other].filter(Boolean), extra);
    // A negative quantity or price breaks almost any rule and says nothing about the change.
    const near = literals.near.filter(n => n >= 0), plainNumbers = __NUMBERS.filter(n => n >= 0);
    const typed = new Map([changed, other].filter(m => m && m.parameters).flatMap(m => {
        const types = (/\((.*)\)$/.exec(m.symbol) || ["", ""])[1].split(/,\s*/);
        return types.length === m.parameters.length ? m.parameters.map((p, i) => [p, types[i]]) : [];
    }));
    const kindOf = name => {
        const accessor = /\.((?:get|is|has)[A-Z]\w*)\(\)$/.exec(name);
        const types = accessor ? [...new Set(__projectMethods.filter(m => m.name === accessor[1] && !(m.parameters || []).length).map(m => m.returnType))] : [typed.get(name)];
        const type = types.length === 1 ? String(types[0]).split(".").pop() : "";
        if (/^(int|long|short|byte|double|float|Integer|Long|Short|Byte|Double|Float|BigDecimal|BigInteger)$/.test(type)) return {kind: "number"};
        if (/^[Bb]oolean$/.test(type)) return {kind: "boolean"};
        if (type === "String") return {kind: "constant", other: {constant: literals.texts[0] || '"some text"'}};
        const constant = type && literals.constants.find(c => c.split(".").slice(-2)[0] === type);
        return constant ? {kind: "constant", other: {constant}} : undefined;
    };
    const wanted = new Map(), aliases = new Map(), seenCalls = new Set();
    typed.forEach((_, name) => { const kind = kindOf(name); if (kind) wanted.set(name, kind); });
    const keys = m => [...(m.reads || []), ...(m.writes || [])];
    const shared = new Set(other ? keys(changed).filter(k => keys(other).includes(k)).map(k => k.split("#")[1].toLowerCase()) : []);
    const accessorOf = name => (/\.(?:get|is)([A-Z]\w*)\(\)$/.exec(name) || [])[1];
    let seed = 11, imprecise = false;
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };

    const round = first => {
        const values = new Map();
        const pick = (name, kind, against) => {
            const pool = __poolFor(literals, name, kind, against, !first && near.length && random(2) ? near : plainNumbers);
            if (pool) values.set(name, pool[first ? kind === "number" ? values.size % 5 : 0 : random(pool.length)]);
            return values.get(name);
        };
        const choose = (name, kind, against) => {
            if (/number\d+$/.test(name)) return undefined;
            if (!wanted.has(name) || wanted.get(name).kind === "nullness" && kind !== "nullness") wanted.set(name, {kind, other: against});
            return !values.has(name) || values.get(name) === name && kind !== "nullness" ? pick(name, kind, against) : values.get(name);
        };
        // The first example reads best with more in stock than is ordered: state before parameters.
        [...wanted].sort(([a], [b]) => first ? Number(!accessorOf(a)) - Number(!accessorOf(b)) : 0).forEach(([name, {kind, other}]) => pick(name, kind, other));
        const outcome = (runner, method, canon) => {
            const out = runner.start(method);
            imprecise = imprecise || out.imprecise;
            if (seenCalls.size < 20) out.calls.forEach(c => seenCalls.add(c));
            const resolved = v => {
                v = runner.settle(v);
                const kind = __isSym(v) && !v.made ? kindOf(v.sym) : undefined;
                return kind ? runner.force(v, kind.kind, kind.other) : v;
            };
            let undecided = out.undecided, returned, state = new Map();
            try {
                returned = resolved(out.value);
                runner.stored.forEach((v, name) => state.set(canon(name), resolved(v)));
            } catch (stop) { if (!stop || !("__undecided" in Object(stop))) throw stop; undecided = undecided || stop.__undecided; }
            return {returned, threw: out.threw, calls: out.calls, state, undecided, show: runner.show};
        };
        const playOther = state => {
            // The other method may call the same object by another name: invoice here, bill there.
            const canon = name => {
                if (aliases.has(name)) return aliases.get(name);
                const accessor = accessorOf(name);
                if (!accessor || !shared.has(accessor.toLowerCase()) || state.has(name) || values.has(name)) return name;
                const match = [...state.keys(), ...wanted.keys()].find(k => accessorOf(k) === accessor);
                if (match) aliases.set(name, match);
                return match || name;
            };
            const runner = __runner(__projectMethods, {...Object.fromEntries(values), ...Object.fromEntries(state)}, (name, kind, against) => {
                const same = canon(name);
                return same !== name && state.has(same) ? state.get(same) : choose(same, kind, against);
            });
            const out = outcome(runner, other, canon);
            return {...out, state: new Map([...state, ...out.state])};
        };
        const play = (version, alone) => {
            const result = outcome(__runner(__projectMethods, Object.fromEntries(values), choose), version, name => name);
            return {result, other: other && !alone && !result.undecided ? playOther(result.state) : undefined};
        };
        const initial = name => {
            const canonical = aliases.get(name) || name, kind = values.has(canonical) ? undefined : wanted.get(canonical) || kindOf(canonical);
            if (kind) { wanted.set(canonical, kind); pick(canonical, kind.kind, kind.other); }
            return values.has(canonical) ? {value: values.get(canonical)} : undefined;
        };
        return {values, play, playOther, initial, canonical: name => aliases.get(name) || name};
    };
    // Later rounds then give every version a value for everything any of them may ask.
    // The changed method goes first: only then is it known which of its names the other method means.
    for (let i = 0; i < 24; i++) { const {play} = round(i === 0); if (data.before) play(data.before, i < 12); play(data.after, i < 12); }
    return {round, names: () => [...wanted.keys(), ...aliases.keys()].filter(__simpleName), imprecise: () => imprecise, seenCalls};
};

/** Thrown when a rule reads a value of something that is null in this example. */
const __ABSENT = {absent: true};
/** What a rule sees: numbers, true/false, null, texts without quotes, and names such as "Status.NEW". */
const __plainValue = (v, show) => v === undefined || v === null || typeof v === "boolean" ? v : typeof v === "number" ? __round(v)
    : typeof v === "string" ? __isText(v) ? v.slice(1, -1) : v : __textOf(v) !== undefined ? __textOf(v) : show(v);
const __describeRun = o => {
    const parts = [o.threw ? "throws " + o.threw : o.returned === undefined ? null : "returns " + o.show(o.returned), o.calls.length ? "calls " + o.calls.slice(0, 3).join(", then ") : null].filter(Boolean);
    return parts.join(" and ") || "does nothing";
};
/** "item.getStock()", not the long expression an interpreter builds for a value it could not follow. */
const __simpleName = name => /^[\w$.]+(?:\(\))?$/.test(name);
const __describeValues = values => [...values].sort(([a], [b]) => Number(__simpleName(b)) - Number(__simpleName(a))).slice(0, 6).map(([k, v]) => k + " = " + (v === k ? "present" : String(v))).join(", ") || "any input";

/** One example per other method, so that the model can write a rule with names that exist. */
const __previews = (data, others) => others.map(other => {
    const simulator = __simulator(data, other), r = simulator.round(true), {result, other: then} = r.play(data.after);
    const view = o => ({...(o.returned === undefined ? {} : {returned: __plainValue(o.returned, o.show)}), ...(o.threw ? {threw: o.threw} : {}), calls: o.calls.slice(0, 4),
        state: Object.fromEntries([...o.state].map(([k, v]) => [k, __plainValue(v, o.show)]))});
    return result.undecided || then && then.undecided ? null : {values: Object.fromEntries([...r.values].filter(([k]) => __simpleName(k)).slice(0, 8).map(([k, v]) => [k, __plainValue(v)])), result: view(result), ...(then ? {other: view(then)} : {})};
});

/**
 * Tests a rule the model wrote, an expression over values, result and other. DevRecall chooses the inputs, runs both
 * versions and decides; the rule only says what must be true. A rule that cannot fail, or that the
 * recorded version did not obey either, says nothing about the change and is refused.
 */
const __checkRule = (data, other, rule, extra, rounds, applies, demand) => {
    // A limit the change moved means the limit the requirement was recorded with.
    const owner = (__projectMethods.find(m => m.symbol === data.after.symbol) || {}).owner;
    const constants = Object.assign({}, ...__projectMethods.filter(m => m.owner === owner).map(m => m.constants), other && other.constants, data.after.constants, data.before.constants);
    const constant = name => {
        if (!Object.hasOwn(constants, name)) return undefined;
        return {value: __isText(constants[name]) ? constants[name].slice(1, -1) : Number.isNaN(Number(constants[name])) ? constants[name] : Number(constants[name])};
    };
    const fixed = name => {
        const found = constant(name);
        if (!found) throw new Error(name + " is not a known constant. " + (Object.keys(constants).length ? "Constants that are: " + Object.keys(constants).slice(0, 8).join(", ") : "Write its value instead"));
        return found.value;
    };
    const simulator = __simulator(data, other, extra);
    const known = () => simulator.names().slice(0, 12).map(n => '"' + n + '"').join(", ");
    const evaluate = (r, run, rule_ = rule) => {
        const look = (label, get) => new Proxy({}, {get: (_, name) => {
            if (typeof name !== "string") return undefined;
            const found = get(name.replace(/\s+/g, ""));
            if (!found) throw new Error(label + '["' + name + '"] does not exist. Names that do: ' + known());
            return found.value;
        }});
        // A rule about previousReport.getFood() says nothing about the case without a previous report.
        const values = look("values", name => {
            const parts = name.split(".");
            for (let i = 1; i < parts.length; i++) { const from = parts.slice(0, i).join("."); if (r.values.has(from) && r.values.get(from) === null) throw __ABSENT; }
            const v = r.initial(name);
            return v ? {value: __plainValue(v.value)} : constant(name);
        });
        const view = (label, o) => {
            if (!o) return new Proxy({}, {get: () => { throw new Error('other needs "then": the method to run after the changed one'); }});
            const shown = {returned: __plainValue(o.returned, o.show), threw: o.threw, calls: __callList(o.calls), state: look(label + ".state", name => {
                const canonical = r.canonical(name), v = o.state.has(canonical) ? {value: o.state.get(canonical)} : r.initial(name);
                return v && {value: __plainValue(v.value, o.show)};
            })};
            return new Proxy(shown, {get: (target, name) => {
                if (typeof name === "string" && !(name in target)) throw new Error(label + "." + name + " does not exist. " + label + " has returned, threw, calls and state");
                return target[name];
            }});
        };
        const holds = rule_(values, view("result", run.result), view("other", run.other), fixed);
        if (typeof holds !== "boolean") throw new Error("The rule must give true or false, not " + (typeof holds === "object" ? "an object" : String(holds)));
        return holds;
    };
    const outcomeOf = run => JSON.stringify([run.result, run.other].map(o => o && [o.threw, o.returned === undefined ? null : o.show(o.returned), o.calls]));
    const tweak = v => typeof v === "number" ? v + 1 : typeof v === "boolean" ? !v : {constant: '"something else"'};
    /** Would the rule notice if the changed method did something else? */
    const notices = (r, run) => {
        const {result} = run, others = [{...result, threw: result.threw ? null : "Exception"}, {...result, calls: []}, {...result, calls: [...simulator.seenCalls]},
            // Another order, or one step left out.
            {...result, calls: [...result.calls].reverse()}, ...result.calls.slice(0, 6).map((_, i) => ({...result, calls: result.calls.filter((_, at) => at !== i)})), ...(result.returned === undefined ? [] : [{...result, returned: tweak(result.returned)}])];
        const changedStates = [...result.state].map(([name, v]) => new Map([...result.state, [name, tweak(v)]]));
        const runs = [...others.map(changed => ({result: changed, other: run.other})), ...changedStates.map(state => ({result: {...result, state}, other: run.other && r.playOther(state)}))];
        return runs.some(changed => { if (changed.other && changed.other.undecided) return false; try { return !evaluate(r, changed); } catch (error) { return true; } });
    };
    const tally = {inputs: 0, broken: 0, repaired: 0, alreadyBroken: 0, different: 0, undecided: 0, notices: false, reason: null, example: null, already: null, held: null, imprecise: false, error: null, inScope: 0, outside: null, aspects: []};
    const describe = (r, before, now) => ({inputs: __describeValues(r.values), before: __describeRun(before.result), after: __describeRun(now.result),
        ...(other ? {otherBefore: __describeRun(before.other), otherAfter: __describeRun(now.other)} : {})});
    try {
        for (let i = 0; i < rounds; i++) try {
            const r = simulator.round(i === 0), before = r.play(data.before), now = r.play(data.after);
            const reason = [before.result, now.result, before.other, now.other].map(o => o && o.undecided).find(Boolean);
            if (reason) { tally.undecided++; tally.reason = tally.reason || reason; continue; }
            const held = evaluate(r, before), holds = evaluate(r, now), differs = outcomeOf(before) !== outcomeOf(now);
            tally.inputs++;
            if (differs) tally.different++;
            if (held && !holds) { tally.broken++; tally.example = tally.example || describe(r, before, now); }
            else if (!held && holds) tally.repaired++;
            else if (!held) { tally.alreadyBroken++; tally.already = tally.already || describe(r, before, now); }
            if (differs) {
                // Where the versions differ: is the rule about that case, and about what changed there?
                if (!applies || evaluate(r, now, applies)) tally.inScope++;
                else if (evaluate(r, before, demand) !== evaluate(r, now, demand)) tally.outside = tally.outside || describe(r, before, now);
                const [a, b] = [before.result, now.result], values = o => JSON.stringify([...o.state].map(([k, v]) => [k, __plainValue(v, o.show)]));
                for (const [name, changed] of [["threw", a.threw !== b.threw], ["returned", !a.threw && !b.threw && a.show(a.returned) !== b.show(b.returned)], ["calls", a.calls.join() !== b.calls.join()], ["state", values(a) !== values(b)]])
                    if (changed && !tally.aspects.includes(name)) tally.aspects.push(name);
            }
            if (holds && differs) tally.held = tally.held || describe(r, before, now);
            if (holds && !tally.notices && i < 20) tally.notices = notices(r, now);
        } catch (error) {
            if (error !== __ABSENT) throw error;
            tally.reason = tally.reason || "the rule reads a value of something that is null";
        }
    } catch (error) { if (!(error instanceof Error)) throw error; tally.error = error.message; }
    tally.notices = tally.notices || tally.broken + tally.repaired > 0;
    tally.imprecise = simulator.imprecise();
    return tally;
};
`;
