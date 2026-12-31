/**
 * Every saved answer can be looked up in the code again. The model words an answer and points at something the code does; everything here is read from the code,
 * so a later version either still does it, no longer does it, or has to be investigated.
 */

/** The project as numbered lines. A line is named after its file, such as PayoutJob.12. */
export interface Project { lines: Map<string, string>; indent: Map<string, number>; order: Map<string, string[]>; methods: Map<string, string[]> }

/** The moment an answer is about, in a form that can be found again: a state that is set, or a method that ends early. */
export type CodeEvent = { value: string; file?: undefined; method?: undefined; row?: undefined } |
    /** `fails`: the moment is that this call does not work. Otherwise it is that the method ends with it, or that it has run. */
    { file: string; method: string; row: string; fails?: boolean; value?: undefined };

export type CodeCheck =
    | { kind: "value"; file: string; /** The line, with # in place of the value. */ code: string; value: number; most: boolean }
    /** Something the code does under certain conditions. `never`: the change that goes against the answer. */
    | { kind: "condition"; file: string; name?: string; statement?: string; conditions: string[]; never: "more" | "fewer" | "other" }
    /** `wanted`: something no call in the project does yet. `known`: lines around the moment that were looked at and do not do it. */
    | { kind: "after"; event: CodeEvent; must: "happens" | "never"; action?: string; wanted?: string; known?: string[] }
    | { kind: "same"; places: { file: string; method: string }[]; terms: string[] };

export type CheckResult = "holds" | "broken" | "not built yet" | "unclear";
export interface Judgement { result: CheckResult; why: string; /** Lines that show it. */ at: string[] }

/** What is saved with a decision, so that it can be looked up later. */
export interface SavedCheck {
    checks: CodeCheck[];
    /** The lines it rested on when it was saved. */
    evidence: { file: string; code: string }[];
    /** Whether the code did it at some point. Before that, a missing part is no broken promise. */
    held: boolean;
    /** Files in which it was last seen to hold. */
    files: string[];
}

const COMMENT = /^(?:\/?\*|\/\/)/, METHOD = /^(?:public |private |protected )?(?:static |final |synchronized |abstract )*[\w<>,.[\] ?]+ (\w+)\(.*\) (?:throws [\w., ]+ )?\{$/, escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const isComment = (row: string) => COMMENT.test(row);
export const fileOf = (id: string) => id.slice(0, id.lastIndexOf("."));
const nameOf = (row: string | undefined) => row === undefined || /^(?:return|new|else|throw|if|for|while|switch|catch|try|\})\b/.test(row) ? undefined : METHOD.exec(row)?.[1];
export const conditionOf = (row: string) => /^(?:\} else )?(?:if|while) \((.*)\) \{$/.exec(row)?.[1];

export function projectOf(sources: { name: string; code: string }[]): Project {
    const project: Project = { lines: new Map(), indent: new Map(), order: new Map(), methods: new Map() };
    for (const { name, code } of sources) {
        // Plain getters and setters say nothing.
        const bare = code.replace(/^(?:package|import)[^\n]*\n/gm, "").replace(/\n *public [\w<>, ]+ (?:get|is)[A-Z]\w*\(\) \{\s*return \w+;\s*\}\n?/g, "\n").replace(/\n *public void set[A-Z]\w*\([^()]*\) \{\s*this\.\w+ = \w+;\s*\}\n?/g, "\n");
        const ids: string[] = [];
        bare.split("\n").filter(row => row.trim()).forEach((row, i) => {
            if (!/\w/.test(row)) return;
            const id = `${name}.${i + 1}`, text = row.trim(), method = nameOf(text);
            ids.push(id); project.lines.set(id, text); project.indent.set(id, row.search(/\S/));
            if (method) project.methods.set(method, [...project.methods.get(method) ?? [], id]);
        });
        project.order.set(name, ids);
    }
    return project;
}

export const rowOf = (id: string, { lines }: Project) => lines.get(id) ?? "";
/** What a line leads to: itself and the lines inside its block. */
export function blockOf(line: string, { indent, order }: Project): string[] {
    const ids = order.get(fileOf(line)) ?? [], rows = [line];
    for (const id of ids.slice(ids.indexOf(line) + 1)) { if (indent.get(id)! <= indent.get(line)!) break; rows.push(id); }
    return rows;
}
/** The line that starts the method around a line. */
export function methodOf(line: string, project: Project): string | undefined {
    const ids = project.order.get(fileOf(line)) ?? [];
    return ids.slice(0, ids.indexOf(line) + 1).reverse().find(id => nameOf(rowOf(id, project)) && blockOf(id, project).includes(line));
}
export const methodName = (line: string, project: Project) => { const start = methodOf(line, project); return start && nameOf(rowOf(start, project)); };

/** The conditions a line stands under: the blocks around it, and the earlier exits it got past. */
export function guards(line: string, project: Project): string[] {
    const { indent, order } = project, start = methodOf(line, project), ids = order.get(fileOf(line)) ?? [], found: string[] = [];
    if (!start) return found;
    let depth = indent.get(line)!;
    for (let i = ids.indexOf(line) - 1; i >= 0 && ids[i] !== start; i--) {
        const id = ids[i]!, row = rowOf(id, project), at = indent.get(id)!, condition = conditionOf(row);
        if (at < depth) { depth = at; if (condition) found.unshift(condition); else if (/^\} (?:else|catch|finally)/.test(row)) found.unshift(row.replace(/^\} | \{$/g, "")); }
        else if (at === depth && condition && /^(?:return|throw|continue|break)\b/.test(rowOf(blockOf(id, project).at(-1)!, project))) found.unshift(`!(${condition})`);
    }
    return found;
}

/** What the project can do: the calls it makes and its own methods. An answer may only be about one of these, or about something new. */
export function actionsOf(ids: string[], project: Project): string[] {
    const names = new Set<string>();
    for (const id of ids) { const row = rowOf(id, project); if (!COMMENT.test(row)) for (const name of [nameOf(row), ...[...row.matchAll(/\.(\w+)\(/g)].map(hit => hit[1])]) if (name && !/^(?:get|is|has|set|equals|contains|value|values|size|stream|instant)(?![a-z])/.test(name)) names.add(name); }
    return [...names];
}

/** Whether a call is made from these lines, directly or through methods of the project. */
function reaches(ids: string[], action: string, project: Project, depth = 5, seen = new Set<string>()): string | undefined {
    for (const id of ids) {
        const row = rowOf(id, project);
        if (nameOf(row) || COMMENT.test(row)) continue;
        for (const [, name] of row.replace(/"[^"]*"/g, '""').matchAll(/(?<!new )\b(\w+)\(/g)) {
            if (name === action) return id;
            if (depth && !seen.has(name!)) { seen.add(name!); if (project.methods.get(name!)?.some(start => reaches(blockOf(start, project).slice(1), action, project, depth - 1, seen))) return id; }
        }
    }
    return undefined;
}

/** Two names for the same thing: one of the methods calls the other. */
export const sameAction = (a: string, b: string, project: Project) => a === b || [[a, b], [b, a]].some(([outer, inner]) => (project.methods.get(outer!) ?? []).some(start => reaches(blockOf(start, project).slice(1), inner!, project, 2)));

const setsState = (row: string) => /\.set\w+\("([^"]+)"\)/.exec(row)?.[1];
const ENDS = /^(?:throw|return)\b/;
export const momentOf = (event: CodeEvent) => event.value !== undefined ? `"${event.value}" is set` : event.fails ? `${event.row.replace(/;$/, "")} fails in ${event.file}.${event.method}` : !ENDS.test(event.row) ? `${event.row.replace(/;$/, "")} has run in ${event.file}.${event.method}` : `${event.file}.${event.method} ends with "${event.row.replace(/;$/, "")}"`;
export function eventOf(line: string, project: Project, fails = false): { event: CodeEvent; line: string; says: string } | undefined {
    const block = blockOf(line, project), method = methodName(line, project), file = fileOf(line);
    for (const id of block) { const value = setsState(rowOf(id, project)); if (value) return { event: { value }, line: id, says: `"${value}" is set in ${file}.${method}` }; }
    // A call to something else may not work. Adding to a list always does.
    const call = (id: string) => /^(?:return |[\w<>, ]+ = )?\w+\.(\w+)\(.*\);$/.exec(rowOf(id, project))?.[1], step = method && block.find(id => /\.set\w+\((?:true|false|[A-Z]\w*\.[A-Z_]+)\);$/.test(rowOf(id, project)) || fails && !/^(?:add|put|append|get|set|merge|remove|equals|is|has)(?![a-z])/.test(call(id) ?? "add"));
    if (step) { const event = { file, method, row: rowOf(step, project), ...(/\.set\w+\([^()]*\);$/.test(rowOf(step, project)) ? {} : { fails }) }; return { event, line: step, says: momentOf(event) }; }
    for (const id of block) { const row = rowOf(id, project); if (method && /^(?:throw|return)\b/.test(row)) return { event: { file, method, row }, line: id, says: `${file}.${method} ends with: ${row.replace(/;$/, "")}` }; }
    return undefined;
}

/** The lines that run after the moment. `unclear`: near it, but the code does not show that they run in this case. */
export function afterwards(event: CodeEvent, project: Project): { sure: string[]; unclear: string[]; noticed: string[] } {
    const { lines, indent, order } = project, sure: string[] = [], unclear: string[] = [], noticed: string[] = [];
    const rest = (line: string) => { const ids = blockOf(methodOf(line, project) ?? line, project), rows: string[] = []; let skip = -1; for (const id of ids.slice(ids.indexOf(line) + 1)) { if (skip >= 0 && indent.get(id)! > skip) continue; skip = /^\} (?:else|catch)/.test(rowOf(id, project)) ? indent.get(id)! : -1; if (skip < 0) rows.push(id); } return rows; };
    const inside = (line: string) => conditionOf(rowOf(line, project)) || /^(?:for|case)\b/.test(rowOf(line, project)) ? blockOf(line, project).slice(1) : rest(line);
    if (event.value !== undefined) for (const [id, row] of lines) {
        if (!row.includes(`"${event.value}"`) || COMMENT.test(row)) continue;
        if (setsState(row) === event.value) sure.push(...rest(id));
        else { noticed.push(id); (/!\s*"|!=|!\w+(?:\.\w+(?:\(\))?)*\.equals/.test(row) ? unclear : sure).push(...inside(id)); }
    }
    else if (event.fails || !ENDS.test(event.row)) {
        const at = (project.methods.get(event.method) ?? []).filter(id => fileOf(id) === event.file).flatMap(start => blockOf(start, project)).find(id => rowOf(id, project) === event.row);
        if (at && event.fails) {
            // Around the call itself, or where the method is used.
            const handled = (id: string) => { const ids = order.get(fileOf(id))!, start = methodOf(id, project), from = ids.slice(0, ids.indexOf(id)).reverse().find(other => /^try\b/.test(rowOf(other, project)) && blockOf(other, project).includes(id) && methodOf(other, project) === start), handler = from && ids.slice(ids.indexOf(id)).find(other => /^\} catch/.test(rowOf(other, project)) && indent.get(other) === indent.get(from)); if (handler) { noticed.push(handler); sure.push(...blockOf(handler, project).slice(1)); } return handler; };
            if (!handled(at)) for (const [id, row] of lines) if (fileOf(id) !== event.file && row.includes(`.${event.method}(`) && !COMMENT.test(row)) handled(id);
        } else if (at) {
            sure.push(...rest(at));
            // What was set to one value is taken care of where it is set to another.
            const [, setter, value] = /\.(set\w+)\((\w+)\);$/.exec(event.row) ?? [];
            if (setter) for (const [id, row] of lines) if (row.includes(`.${setter}(`) && !row.includes(`.${setter}(${value})`) && !COMMENT.test(row)) { noticed.push(id); sure.push(id, ...rest(id)); }
        }
    }
    else {
        for (const start of (project.methods.get(event.method) ?? []).filter(id => fileOf(id) === event.file)) { const body = blockOf(start, project), end = body.find(id => rowOf(id, project) === event.row); if (end) sure.push(...body.slice(0, body.indexOf(end)).filter(id => indent.get(id) === indent.get(end) && guards(end, project).join() === guards(id, project).join())); }
        for (const [id, row] of lines) {
            if (fileOf(id) === event.file || !row.includes(`.${event.method}(`) || COMMENT.test(row)) continue;
            if (event.row.startsWith("throw")) {
                const ids = order.get(fileOf(id))!, from = ids.slice(0, ids.indexOf(id)).reverse().find(other => /^try\b/.test(rowOf(other, project)) && indent.get(other)! < indent.get(id)!), handler = from && ids.slice(ids.indexOf(id)).find(other => /^\} catch/.test(rowOf(other, project)) && indent.get(other) === indent.get(from));
                if (handler) { noticed.push(handler); sure.push(...blockOf(handler, project).slice(1)); }
            } else if (!/^\w+\.\w+\(.*\);$/.test(row)) { noticed.push(id); (/^return false/.test(event.row) && new RegExp(`^(?:if|while) \\(!\\w+\\.${event.method}\\(`).test(row) ? sure : unclear).push(...inside(id)); }
        }
    }
    return { sure, unclear, noticed };
}

/** Who could take care of what happens at a line: a state is looked for by its value, a refusal or a result at the callers. */
export function follow(line: string, project: Project, event?: CodeEvent): { found: string[]; notes: string[] } {
    const block = blockOf(line, project), rows = block.map(id => rowOf(id, project)), notes: string[] = [], found: string[] = [];
    for (const value of rows.flatMap(row => setsState(row) ?? [])) {
        const hits = [...project.lines].filter(([id, row]) => !block.includes(id) && row.includes(`"${value}"`) && !COMMENT.test(row)).map(([id]) => id);
        if (hits.length) found.push(...hits); else notes.push(`"${value}" is set, and no other line of the project looks at it.`);
    }
    if (event && event.value === undefined && (event.fails || !ENDS.test(event.row))) {
        const { noticed } = afterwards(event, project);
        return { found: noticed, notes: noticed.length ? [] : [event.fails ? "Nothing in the project catches it when this call fails." : "No other line of the project takes this back or carries on with it."] };
    }
    const end = rows.find(row => /^(?:throw|return)\b/.test(row)), name = methodName(line, project);
    if (end && name) {
        const callers = [...project.lines].filter(([id, row]) => fileOf(id) !== fileOf(line) && row.includes(`.${name}(`) && !COMMENT.test(row)), { noticed } = afterwards({ file: fileOf(line), method: name, row: end }, project);
        found.push(...noticed);
        for (const [id, row] of callers) if (!noticed.includes(id) && !(end.startsWith("throw") && noticed.some(other => fileOf(other) === fileOf(id)))) notes.push(`${id} (${row}) uses this, but does not notice when it ends this way.`);
        if (!callers.length) notes.push("These files do not show who uses this.");
    }
    return { found: [...new Set(found)], notes };
}

const cutAt = (condition: string, sign: string) => { const parts: string[] = []; let depth = 0, from = 0; for (let i = 0; i < condition.length; i++) { if (condition[i] === "(") depth++; else if (condition[i] === ")") depth--; else if (!depth && condition.startsWith(sign, i)) { parts.push(condition.slice(from, i).trim()); from = i + 2; } } parts.push(condition.slice(from).trim()); return parts; };
/** The single conditions that all have to be true. !(a || b) is the same as !a and !b. */
export const single = (condition: string): string[] => cutAt(condition, "&&").flatMap(part => {
    const inner = /^!\((.*)\)$/.exec(part)?.[1];
    if (inner === undefined || [...inner].reduce((depth, sign) => depth < 0 ? depth : depth + Number(sign === "(") - Number(sign === ")"), 0) < 0) return [part];
    const either = cutAt(inner, "||");
    return either.length > 1 ? either.flatMap(one => single(`!(${one})`)) : /^!/.test(inner) && cutAt(inner, "&&").length === 1 ? single(inner.slice(1).replace(/^\((.*)\)$/, "$1")) : /^[\w.()]+ == null$/.test(inner) ? [inner.replace("==", "!=")] : [part];
});
/** The line that gives a number its name, such as MAX_ATTEMPTS = 3, in this file or in the named one. */
export function constantLine(name: string, file: string, project: Project): string | undefined {
    const [field, type = file] = name.split(".").reverse() as [string, string?];
    return (project.order.get(type) ?? []).find(id => new RegExp(`\\b${escape(field)} = -?\\d+(?:\\.\\d+)?;$`).test(rowOf(id, project)) && !methodOf(id, project));
}
export const constantsIn = (condition: string, file: string, project: Project) => [...new Set(condition.replace(/"[^"]*"/g, '""').match(/(?<![\w.])(?:[A-Z]\w*\.)?[A-Za-z_]\w*\b(?![\w(.])/g) ?? [])].flatMap(name => { const line = constantLine(name, file, project); return line ? [{ name, line }] : []; });
/** Conditions with the numbers behind the names. "attempts >= MAX" reads the same when MAX is changed, and means something else. */
const inlined = (conditions: string[], file: string, project: Project) => conditions.map(condition => constantsIn(condition, file, project).reduce((text, { name, line }) => text.replace(new RegExp(`(?<![\\w.])${escape(name)}(?![\\w(.])`, "g"), /= (-?[\d.]+);$/.exec(rowOf(line, project))![1]!), condition));

/** What a higher number means: which statement then happens in more or fewer cases. Read from the comparison the number is used in. */
export function effectOf(line: string, project: Project): { statement: string; higher: "more" | "fewer" } | undefined {
    const file = fileOf(line), name = /(\w+) = -?[\d.]+;$/.exec(rowOf(line, project))?.[1], found = new Map<string, { statement: string; higher: "more" | "fewer" }>();
    if (!name) return undefined;
    for (const id of project.order.get(file) ?? []) {
        const condition = conditionOf(rowOf(id, project));
        if (!condition || !new RegExp(`\\b${escape(name)}\\b`).test(condition)) continue;
        const hit = [...condition.matchAll(/([^&|]+?) (<=|>=|<|>) ([^&|]+)/g)].find(([text]) => new RegExp(`\\b${escape(name)}\\b`).test(text));
        // Only a plain comparison: under a "not", in a product or after a minus the direction is not certain.
        if (!hit || /!\(|[*\/%]/.test(condition) || new RegExp(`- ${escape(name)}\\b`).test(hit[0])) return undefined;
        const right = new RegExp(`\\b${escape(name)}\\b`).test(hit[3]!), trueMore = hit[2]!.startsWith("<") === right, about = guarded(id, project), inside = about && blockOf(id, project).includes(about);
        // Another condition says nothing by itself. What the method does in the end does.
        const step = about && conditionOf(rowOf(about, project)) && !inside ? project.order.get(file)!.filter(other => methodOf(other, project) === methodOf(id, project) && /^[\w.]+\(.*\);$/.test(rowOf(other, project)) && guards(other, project).some(part => part.startsWith("!") && part.includes(condition))).at(-1) : about;
        if (step) found.set(id, { statement: rowOf(step, project).replace(/;$/, ""), higher: trueMore === Boolean(inside) ? "more" : "fewer" });
    }
    return found.size === 1 ? [...found.values()][0] : undefined;
}
/** Which way a limit moved, when nothing but one number in a comparison is different. */
function moved(old: string, now: string): "more" | "fewer" | undefined {
    const parts = (text: string) => text.split(/((?:[<>]=?) -?\d+(?:\.\d+)?)(?![\w.])/), [a, b] = [parts(old), parts(now)], off = a.map((part, i) => part === b[i] ? -1 : i).filter(i => i >= 0);
    if (a.length !== b.length || off.length !== 1 || off[0]! % 2 === 0) return undefined;
    const [[one, from], [two, to]] = [a[off[0]!]!.split(" "), b[off[0]!]!.split(" ")] as [[string, string], [string, string]], before = a.slice(0, off[0]!).join("");
    // Under a "not" that is around more than the comparison itself, the direction is not read off so simply.
    if (one !== two || /!\(/.test(before.replace(/^!\(/, ""))) return undefined;
    return (Number(to) > Number(from)) === one.startsWith(">") === !before.startsWith("!(") ? "fewer" : "more";
}
/** Whether a condition lets more or fewer cases through than the saved one. Undefined when reading alone does not tell. */
export function compare(old: string[], now: string[]): "same" | "more" | "fewer" | undefined {
    const [a, b] = [old, now].map(list => [...new Set(list.flatMap(single))]) as [string[], string[]], lost = a.filter(part => !b.includes(part)), added = b.filter(part => !a.includes(part));
    if (!lost.length || !added.length) return !lost.length && !added.length ? "same" : lost.length ? "more" : "fewer";
    const has = (whole: string, part: string) => { const either = cutAt(whole.replace(/^\((.*)\)$/, "$1"), "||"), own = cutAt(part.replace(/^\((.*)\)$/, "$1"), "||"); return either.length > own.length && own.every(one => either.includes(one)); };
    return lost.length > 1 || added.length > 1 ? undefined : moved(lost[0]!, added[0]!) ?? (has(added[0]!, lost[0]!) ? "more" : has(lost[0]!, added[0]!) ? "fewer" : undefined);
}

const TERM = /\.((?:get|is|has)[A-Z]\w*)\(\)(?!\.(?:get|is|has)[A-Z])|"([^"]+)"/g;
/** What a method decides by: the data it looks at in its conditions. */
export function termsOf(file: string, method: string, project: Project): string[] | undefined {
    const start = project.methods.get(method)?.find(id => fileOf(id) === file), found = new Set<string>();
    for (const id of start ? blockOf(start, project).slice(1) : []) { const row = rowOf(id, project); if (conditionOf(row) || /^(?:return|boolean|for)\b/.test(row)) for (const [, getter, value] of row.matchAll(TERM)) found.add((getter ?? value)!); }
    return start ? [...found].sort() : undefined;
}

export const valueIn = (row: string) => /(?:=\s*|\(|:)(-?\d+(?:\.\d+)?)(?=;|\)|\})/.exec(row)?.[1];
const withHole = (row: string, value: string) => row.replace(new RegExp(`((?:=\\s*|\\(|:))${escape(value)}(?=;|\\)|\\})`), "$1#");
export const valueCheck = (line: string, value: string, most: boolean, project: Project): CodeCheck => ({ kind: "value", file: fileOf(line), code: withHole(rowOf(line, project), value), value: Number(value), most });

/** An exit that gives nothing. Returning what was asked for is no refusal. */
const refuses = (row: string) => /^throw\b|^return(?: (?:false|null|0|-1|""|Optional\.empty\(\)|(?:List|Set|Map|Collections)\.\w+\(\)))?;$/.test(row);
/** What a condition decides about. When it only stops somebody, that is what comes after it for all others. */
export function guarded(line: string, project: Project): string | undefined {
    if (!conditionOf(rowOf(line, project))) return line;
    const block = blockOf(line, project), ids = project.order.get(fileOf(line))!, after = ids.slice(ids.indexOf(block.at(-1)!) + 1).find(id => !/^try\b/.test(rowOf(id, project)));
    return refuses(rowOf(block.at(-1)!, project)) && after && methodOf(after, project) === methodOf(line, project) ? after : block[1];
}
export function conditionCheck(line: string, project: Project, never: "more" | "fewer" | "other"): CodeCheck | undefined {
    const row = rowOf(line, project), file = fileOf(line), name = /^boolean (\w+) = /.exec(row)?.[1];
    if (name) return { kind: "condition", file, name, conditions: inlined([row.replace(/^boolean \w+ = |;$/g, "")], file, project), never };
    const inner = guarded(line, project);
    return inner ? { kind: "condition", file, statement: rowOf(inner, project), conditions: inlined(guards(inner, project), file, project), never } : undefined;
}

/** Looks a saved check up in the code. `held`: the code did it before. */
export function judge(checks: CodeCheck[], project: Project, held: boolean): Judgement {
    const all = checks.map(check => judgeOne(check, project, held));
    return (["broken", "unclear", "not built yet", "holds"] as const).map(result => all.find(one => one.result === result)).find(Boolean)!;
}
function judgeOne(check: CodeCheck, project: Project, held: boolean): Judgement {
    const say = (result: CheckResult, why: string, at: string[] = []): Judgement => ({ result, why, at }), missing: CheckResult = held ? "broken" : "not built yet";
    if (check.kind === "value") {
        const pattern = new RegExp("^" + check.code.split("#").map(escape).join("(-?[\\d.]+)") + "$"), id = (project.order.get(check.file) ?? []).find(one => pattern.test(rowOf(one, project)));
        if (!id) return say("unclear", "the value is not where it was");
        const now = Number(pattern.exec(rowOf(id, project))![1]);
        return (check.most ? now > check.value : now < check.value) ? say("broken", `the value is ${now}, but may not be ${check.most ? "higher" : "lower"} than ${check.value}`, [id]) : say("holds", `the value is ${now}`, [id]);
    }
    if (check.kind === "condition") {
        const own = project.order.get(check.file), found = (own ?? []).filter(id => check.name ? rowOf(id, project).startsWith(`boolean ${check.name} = `) : rowOf(id, project) === check.statement).map(id => { const now = inlined(check.name ? [rowOf(id, project).replace(/^boolean \w+ = |;$/g, "")] : guards(id, project), check.file, project); return { id, now, way: compare(check.conditions, now) }; });
        if (!own) return say("unclear", "the file is not where it was");
        if (!found.length) {
            // Written differently is not gone.
            const call = /([\w$]+)\((?=[^()]*(?:\([^()]*\)[^()]*)*\);?$)/.exec(check.statement ?? "")?.[1], near = call && own.find(id => new RegExp(`\\b${escape(call)}\\(`).test(rowOf(id, project)) && !nameOf(rowOf(id, project)) && (check.statement!.match(/\b[A-Z][A-Z0-9_]+\b|"[^"]+"/g) ?? []).every(word => rowOf(id, project).includes(word)));
            if (check.name || near || /^(?:return|throw)\b/.test(check.statement!)) return say("unclear", "it is written differently now", near ? [near] : []);
            return check.never === "more" ? say("holds", "it does not happen any more, which is allowed") : say("broken", "it does not happen any more");
        }
        const best = found.find(one => one.way === "same") ?? found[0]!;
        if (best.way !== "same" && found.length > 1) return say("unclear", "the same statement stands in several places, and one of them was changed", found.map(one => one.id));
        if (best.way === "same") return say("holds", "it happens under the same conditions", [best.id]);
        if (!best.way) return say("unclear", "the condition was rewritten", [best.id]);
        return best.way === check.never || check.never === "other" ? say("broken", `it happens in ${best.way} cases than before, now ${best.now.length ? `only if ${best.now.flatMap(single).join(" and ")}` : "every time"}`, [best.id]) : say("holds", `it happens in ${best.way} cases than before, which is allowed`, [best.id]);
    }
    if (check.kind === "after") {
        const { sure, unclear, noticed } = afterwards(check.event, project), action = check.action, moment = momentOf(check.event);
        if (!action) {
            const hit = [...noticed, ...sure].find(id => !check.known?.includes(rowOf(id, project)));
            return hit ? say("unclear", `some code takes care of it now when ${moment}, and it has to be looked at whether it does what was wanted`, [hit]) : say(missing, `nothing takes care of it when ${moment}`);
        }
        const hit = reaches(sure, action, project), maybe = hit ? undefined : reaches(unclear, action, project);
        if (maybe) return say("unclear", `${action} is called near the place where ${moment}, but not clearly in this case`, [maybe]);
        if (check.must === "never") return hit ? say("broken", `${action} is called after ${moment}`, [hit]) : say("holds", `nothing calls ${action} after ${moment}`);
        return hit ? say("holds", `${action} is called after ${moment}`, [hit]) : say(missing, `nothing calls ${action} after ${moment}`, noticed);
    }
    const places = check.places.map(place => ({ ...place, terms: termsOf(place.file, place.method, project) })), off = places.filter(place => place.terms && place.terms.join() !== check.terms.join());
    const at = places.flatMap(place => project.methods.get(place.method)?.filter(id => fileOf(id) === place.file) ?? []);
    if (places.some(place => !place.terms)) return say("unclear", "one of the two places is gone", at);
    return off.length ? say(missing, off.map(place => `${place.file}.${place.method} decides by ${place.terms!.join(", ") || "nothing"}`).join(" and "), at) : say("holds", "both places decide by the same data", at);
}
