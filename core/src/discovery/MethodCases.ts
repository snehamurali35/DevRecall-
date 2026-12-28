import { inSandbox, type AnalysisData } from "../semantic/AnalysisSandbox.js";

/**
 * What a method does on concrete inputs, computed before anyone is asked about it. A question such as
 * "is validation sufficient?" cannot be answered precisely; "at 100 there is no discount, at 101 there is:
 * is 100 included?" can. The interpreter is the one historical verification uses to compare two versions.
 */
export interface MethodCase {
    /** Only the inputs that matter for the result. */
    inputs: string;
    result: string;
    /** Why this case was picked. */
    note: string;
    /** What the earlier version did on the same inputs, when the method changed. */
    before?: string;
}
/** `trials` are further runs, to test rules on. They are not shown to the model. */
export interface MethodCases { cases: MethodCase[]; trials: MethodCase[]; undecided: string | null }

const MAX_CASES = 8;
const MAX_RESULT = 220;

/** Runs in the sandbox; uses the helpers of METHOD_RUNNER. */
const EXPLORE = String.raw`(() => {
    // A limit often sits in a helper: verify(account, amount) compares with DAILY_LIMIT.
    const helpers = data.methods.filter(m => m.tree && data.after.calls.some(c => c === m.name || c.endsWith("." + m.name))).slice(0, 6);
    const simulator = __simulator(data, undefined), limits = __literals([data.after, ...helpers]).near.filter((n, i, all) => all.includes(n - 1) && all.includes(n + 1));
    const cases = [], trials = [], tried = new Set(), seen = new Set(), found = new Set();
    let undecided = null, runs = 0;
    const play = r => { runs++; const o = r.play(data.after).result; if (o.undecided) { undecided = undecided || o.undecided; return null; } return o; };
    const text = o => __describeRun(o);
    // Numbers, and texts passed on, differ for almost every input. What the method decides shows in the rest.
    const returned = o => { const shown = o.show(o.returned); return typeof o.returned === "number" ? "number" : /^[\w$.]+$|^"[^"]*"$/.test(shown) ? shown : shown.replace(/"[^"]*"|\b\d+(?:\.\d+)?\b/g, "#"); };
    const kind = o => JSON.stringify([o.threw, returned(o), o.calls.map(c => c.replace(/[(=].*$/s, "").trim())]);
    const earlier = r => { if (!data.before || !data.before.tree) return undefined; const o = r.play(data.before).result; return o.undecided ? undefined : text(o); };
    /** Runs with some inputs replaced, and puts the originals back. */
    const withInputs = (r, changes, use) => {
        const old = Object.keys(changes).map(name => [name, r.values.get(name)]);
        Object.entries(changes).forEach(([name, v]) => r.values.set(name, v));
        try { const o = play(r); return o && use(o); } finally { old.forEach(([name, v]) => r.values.set(name, v)); }
    };
    const far = 2 * Math.max(100, ...limits);
    const constants = __literals([data.after]).constants;
    // "previousReport = null" leads elsewhere than a report that is there, so it has to be named next to the other inputs.
    const others = (v, name) => v === name ? [null] : typeof v === "number" ? [v + 1, v + far, 0] : typeof v === "boolean" ? [!v] : v === null ? [name] : __constantName(v) ? [...constants.filter(c => c !== v && c.replace(/[^.]*$/, "") === v.replace(/[^.]*$/, "")).slice(0, 4), v.replace(/[^.]*$/, "ANOTHER_VALUE")] : __isText(v) ? ['"another text"'] : [];
    const relevant = r => {
        const base = play(r), before = base && earlier(r);
        return base ? [...r.values.keys()].filter(__simpleName).filter(name => others(r.values.get(name), name).some(v => withInputs(r, {[name]: v}, o => text(o) !== text(base) || earlier(r) !== before))) : [];
    };
    // An input that matters in some run is shown in every run: "any input" would be wrong when two conditions hide each other.
    const matters = new Set();
    for (let i = 0; i < 12; i++) relevant(simulator.round(i === 0)).forEach(name => matters.add(name));
    const describe = r => [...matters].filter(name => r.values.has(name)).slice(0, 6).map(name => name + " = " + (r.values.get(name) === name ? "present" : String(r.values.get(name)))).join(", ") || "any input";
    const add = (r, note, changes = {}) => withInputs(r, changes, o => {
        const inputs = describe(r);
        if (seen.has(inputs)) return;
        seen.add(inputs);
        cases.push({inputs, result: text(o), note, before: earlier(r)});
    });
    for (let i = 0; i < 40 && runs < 2000; i++) {
        const r = simulator.round(i === 0), base = play(r);
        if (!base) continue;
        const names = relevant(r), numeric = [...r.values].filter(([name, v]) => typeof v === "number" && __simpleName(name)).map(([name]) => name);
        for (const name of numeric) for (const n of limits) {
            if (found.has(name + n) || runs > 2000) continue;
            const at = [n - 2, n - 1, n, n + 1, n + 2].map(v => withInputs(r, {[name]: v}, o => ({kind: kind(o), value: typeof o.returned === "number" ? o.returned : null})));
            if (at.some(o => !o)) continue;
            // Between which two neighbours does the behavior change? A straight line of numbers has no such place.
            const step = k => at[k + 1].value === null || at[k].value === null ? 0 : at[k + 1].value - at[k].value;
            const same = (a, b) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a));
            const straight = at.every(o => o.kind === at[0].kind) && [1, 2, 3].every(k => same(step(k), step(0)));
            const bent = [1, 2].filter(k => at[k].kind !== at[k + 1].kind);
            // The step before the limit is as before, so the limit itself still belongs to the lower side; otherwise it starts the upper side.
            const first = straight ? 0 : bent.length ? bent[0] : same(step(0), step(1)) ? 2 : same(step(2), step(3)) ? 1 : 0;
            if (!first) continue;
            const low = n - 2 + first;
            // 99 to 100 is found from 99 and from 100; report the change once.
            if (found.has(name + "@" + low)) continue;
            found.add(name + n); found.add(name + "@" + low); matters.add(name);
            add(r, "last value of " + name + " before the behavior changes", {[name]: low});
            add(r, "first value of " + name + " with the other behavior", {[name]: low + 1});
        }
        // Two conditions that each matter: what happens when both apply is rarely written down.
        const switches = names.filter(name => typeof r.values.get(name) === "boolean");
        for (const [a, b] of switches.flatMap((x, k) => switches.slice(k + 1).map(y => [x, y]))) {
            if (found.has(a + "&" + b)) continue;
            const results = [[true, true], [true, false], [false, true]].map(([x, y]) => withInputs(r, {[a]: x, [b]: y}, text));
            if (results.some(o => !o) || new Set(results).size < 2) continue;
            found.add(a + "&" + b);
            add(r, a + " and " + b + " both true", {[a]: true, [b]: true});
            add(r, "only " + a, {[a]: true, [b]: false});
        }
        const inputs = describe(r);
        if (trials.length < 24 && !tried.has(inputs)) { tried.add(inputs); trials.push({inputs, result: text(base), note: "", before: earlier(r)}); }
        const outcome = "outcome " + kind(base);
        if (!found.has(outcome) && found.size < 60) { found.add(outcome); add(r, "example of this outcome"); }
    }
    return {cases, trials, undecided};
})()`;

/** Places where the behavior changes first: they carry a decision, an ordinary example does not. */
const rank = (item: MethodCase) => /^(?:last|first) value/.test(item.note) ? 0 : /both true|^only /.test(item.note) ? 1 : 2;

/** The simulator's stand-in for "a value the code does not name". */
export const plainValues = (text: string) => text.replace(/\b(?:\w+\.)*?(\w+)\.ANOTHER_VALUE\b/g, "another $1");

export async function methodCases(data: AnalysisData): Promise<MethodCases> {
    if (!data.after.shape) return { cases: [], trials: [], undecided: "the code of this method is not available" };
    try {
        const clip = (text: string) => text.length <= MAX_RESULT ? text : text.slice(0, MAX_RESULT - 1) + "…";
        const { value, error } = await inSandbox<MethodCases>(EXPLORE, data);
        if (!value) return { cases: [], trials: [], undecided: error ?? "no result" };
        const clean = (item: MethodCase): MethodCase => ({ inputs: plainValues(item.inputs), result: clip(plainValues(item.result)), note: item.note, ...(item.before === undefined ? {} : { before: clip(plainValues(item.before)) }) });
        const outcomes = value.cases.filter(item => rank(item) === 2).slice(0, 3), decisive = value.cases.filter(item => rank(item) < 2).sort((a, b) => rank(a) - rank(b));
        return { cases: [...decisive.slice(0, MAX_CASES - outcomes.length), ...outcomes].map(clean), trials: value.trials.map(clean), undecided: value.undecided };
    } catch (error) {
        return { cases: [], trials: [], undecided: String(error).slice(0, 200) };
    }
}
