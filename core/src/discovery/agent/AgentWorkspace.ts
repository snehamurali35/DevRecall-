import type { DependencyIndex, MethodEntry } from "../../dependencies/DependencyIndex.js";
import type { Decision } from "../../models/Decision.js";
import { semanticDecisionKey, semanticFacts, referenceSemanticFacts, dataSemanticFacts } from "../../semantic/SemanticEvidence.js";
import { dataAccessFact } from "../../semantic/BusinessFacts.js";
import { methodFingerprint } from "../DiscoveryEvidence.js";
import type { InvestigatedSource } from "../Provenance.js";

/**
 * Read-only investigation tools. They expose only bounded, literal-redacted
 * facts already produced by the analyzer, never source text, files or network,
 * and only for methods in the neighbourhood of an anchor under review.
 */
export const AGENT_TOOLS = ["callees", "callers", "method_facts", "decisions_for", "find_references", "data_users", "data_readers", "data_writers"] as const;
export type AgentTool = typeof AGENT_TOOLS[number];

export interface AgentAnchor { id: string; file: string; symbol: string }
export interface Lookup { tool: AgentTool; anchor: string; symbol: string; query?: string }
export interface LookupOutcome { ok: boolean; note: string; added: number }

const MAX_NEIGHBORS = 8;        // symbols an anchor may inspect
const MAX_EXTRA_PER_ANCHOR = 8; // facts retained per anchor
const MAX_FACTS_PER_METHOD = 4;
const MAX_ENTRIES_PER_LOOKUP = 3;
const MAX_REFERENCE_FACTS_PER_METHOD = 2;
const SEEN_STATUS = new Set(["accepted", "dismissed", "unresolved"]);

const shortName = (entry: MethodEntry) =>
    entry.links.ownerType.split(".").pop() + "#" + entry.links.methodName + "/" + entry.links.arity;

function relatedFacts(entry: MethodEntry, relation: string): string[] {
    const all = semanticFacts(entry.method);
    const picked = [
        ...all.filter(f => f.startsWith("Data access: ")).slice(0,1),
        ...all.filter(f => f.startsWith("Business: Guard: ")).slice(0,1),
        ...all.filter(f => f.startsWith("Call context: ")).slice(0, 3),
        ...all.filter(f => f.startsWith("Call context coverage")).slice(0, 1),
        ...all.filter(f => f.startsWith("Explicit annotation: ")).slice(0, 2),
        ...all.filter(f => /^Lexical call \d+:/.test(f)).slice(0, 3)
    ].slice(0, MAX_FACTS_PER_METHOD);
    return picked.map(f => ("Related " + relation + " " + shortName(entry) + ": " + f).slice(0, 160));
}

export class AgentWorkspace {
    private readonly allowed = new Map<string, Map<string, string>>(); // anchor -> symbol -> file
    private readonly extra = new Map<string, { text: string; source: InvestigatedSource }[]>();
    private readonly freshness = new Map<string, boolean>();
    private readonly done = new Set<string>();

    /**
     * `isFresh` verifies (and may refresh) a linked file before its facts are used, so
     * evidence is never taken from a stale index. Without it, files are trusted as indexed.
     */
    constructor(private readonly index: DependencyIndex, private readonly decisions: Decision[],
                private readonly anchors: AgentAnchor[],
                private readonly isFresh?: (file: string) => Promise<boolean>) {
        for (const anchor of anchors) {
            const neighbors = new Map<string, string>([[anchor.symbol, anchor.file]]);
            for (const entry of [...index.callees(anchor.file, anchor.symbol), ...index.callers(anchor.file, anchor.symbol)]) {
                if (neighbors.size < MAX_NEIGHBORS && !neighbors.has(entry.method.symbol)) neighbors.set(entry.method.symbol, entry.file);
            }
            this.allowed.set(anchor.id, neighbors);
            this.extra.set(anchor.id, []);
        }
    }

    /** True when at least one anchor has a resolvable neighbour worth investigating. */
    hasNeighbors(): boolean {
        return [...this.allowed.values()].some(neighbors => neighbors.size > 1);
    }

    /**
     * A declared-type call occurrence may exist even without a resolved graph neighbour (for example a
     * repository interface). Same-name matches alone do not justify an investigation: they are too noisy
     * and each investigation costs extra model calls.
     */
    hasReferenceCandidates(): boolean {
        return this.anchors.some(anchor => this.index.hasTypedReferences(anchor.file, anchor.symbol));
    }

    /** Observed names worth offering to the model: only those with a candidate right now. */
    suggestedQueries(anchorId: string, symbol: string): string[] {
        const file = this.allowed.get(anchorId)?.get(symbol);
        return file ? this.index.referenceQueriesWithHits(file, symbol) : [];
    }

    referenceQueries(anchorId: string, symbol: string): string[] {
        const file = this.allowed.get(anchorId)?.get(symbol);
        return file ? this.index.referenceQueries(file, symbol) : [];
    }

    /**
     * No additional model request: if investigation retrieved nothing, try one observed name per anchor.
     * Only declared-type candidates are seeded; a name-only match is never added without the model asking.
     */
    async seedEmptyReferences(): Promise<number> {
        let added = 0;
        for (const anchor of this.anchors) {
            if (this.extra.get(anchor.id)?.length) continue;
            for (const query of this.referenceQueries(anchor.id, anchor.symbol)) {
                if (this.index.references(anchor.file, anchor.symbol, query, 1, true).length === 0) continue;
                const outcome = await this.run({tool:"find_references", anchor:anchor.id, symbol:anchor.symbol, query}, {typedOnly:true});
                added += outcome.added;
                break; // One bounded fallback attempt per anchor.
            }
        }
        return added;
    }

    dataQueries(anchorId: string, symbol: string): string[] {
        const file = this.allowed.get(anchorId)?.get(symbol);
        if (!file) return [];
        const method = this.index.method(file,symbol)?.method;
        return this.index.dataQueries(file,symbol).map(key=>{
            const others=this.index.dataUsers(key).filter(e=>e.file!==file || e.method.symbol!==symbol);
            const accesses=method?.dataAccesses?.filter(a=>a.key===key) ?? [];
            const score=Number(accesses.some(a=>a.mode!=="READ"))*4+
                Number(others.some(e=>e.file!==file))*2+Number(accesses.some(a=>a.kind!=="declared-field"));
            return {key,others,score};
        }).filter(e=>e.others.length>0).sort((a,b)=>b.score-a.score).map(e=>e.key).slice(0,10);
    }

    /** Seed one candidate shared field per anchor before model tool selection. */
    async seedData(): Promise<number> {
        let added = 0;
        for (const anchor of this.anchors) {
            const query = this.dataQueries(anchor.id,anchor.symbol)[0];
            if (query) added += (await this.run({tool:"data_users",anchor:anchor.id,symbol:anchor.symbol,query})).added;
        }
        return added;
    }

    /** Reserve room for model-selected data/call lookups. */
    async seedCallers(): Promise<number> {
        let added=0;
        for (const anchor of this.anchors) {
            if (!this.index.callers(anchor.file,anchor.symbol).length || (this.extra.get(anchor.id)?.length ?? 0)>=4) continue;
            added += (await this.run({tool:"callers",anchor:anchor.id,symbol:anchor.symbol},{maxAdded:2})).added;
        }
        return added;
    }

    allowedSymbols(anchorId: string): string[] {
        return [...(this.allowed.get(anchorId)?.keys() ?? [])];
    }

    extraFacts(): Record<string, string[]> {
        return Object.fromEntries([...this.extra].filter(([, items]) => items.length)
            .map(([id, items]) => [id, items.map(item => item.text)]));
    }

    /** Provenance aligned index-for-index with extraFacts(). */
    extraSources(): Record<string, InvestigatedSource[]> {
        return Object.fromEntries([...this.extra].filter(([, items]) => items.length)
            .map(([id, items]) => [id, items.map(item => item.source)]));
    }

    /** Compact view for the step prompt: id, text and (for references) candidate strength. */
    observations() {
        return [...this.extra].flatMap(([id, items]) => items.map((item, i) => ({
            id:id + ".T" + (i + 1), text:item.text,
            ...(item.source.referenceMatch ? {match:item.source.referenceMatch} : {})
        })));
    }

    private async fresh(file: string): Promise<boolean> {
        if (!this.isFresh) return true;
        const known = this.freshness.get(file);
        if (known !== undefined) return known;
        let ok = false;
        try { ok = await this.isFresh(file); } catch { ok = false; }
        this.freshness.set(file, ok);
        return ok;
    }

    async run(lookup: Lookup, options: { typedOnly?: boolean; maxAdded?: number } = {}): Promise<LookupOutcome> {
        const neighbors = this.allowed.get(lookup.anchor);
        if (!neighbors) return { ok: false, added: 0, note: "Unknown anchor." };
        const file = neighbors.get(lookup.symbol);
        if (!file) return { ok: false, added: 0, note: "Symbol is outside this anchor's neighbourhood." };
        if (lookup.tool === "find_references") {
            const query = lookup.query;
            if (!query || !this.referenceQueries(lookup.anchor,lookup.symbol).includes(query)) {
                return {ok:false, added:0, note:"Search must name an observed function of the selected method."};
            }
        }
        const dataTool = lookup.tool === "data_users" || lookup.tool === "data_readers" || lookup.tool === "data_writers";
        if (dataTool && (!lookup.query || !this.dataQueries(lookup.anchor,lookup.symbol).includes(lookup.query)))
            return {ok:false,added:0,note:"Data search must use an observed candidate property of the selected method."};
        const key = JSON.stringify([lookup.tool, lookup.anchor, lookup.symbol, lookup.query ?? null]);
        if (this.done.has(key)) return { ok: false, added: 0, note: "Lookup already performed." };
        this.done.add(key);

        if (dataTool) return this.findData(lookup,file);
        if (lookup.tool === "find_references") return this.findReferences(lookup, file, options.typedOnly === true);
        const target = this.anchors.find(a => a.id === lookup.anchor)!;
        const relation = lookup.tool === "callees" ? "callee" : lookup.tool === "callers" ? "caller" : "method";
        const found: { text: string; source: InvestigatedSource }[] = [];
        let entries: MethodEntry[] = [];
        const resolve = (): MethodEntry[] => {
            switch (lookup.tool) {
                case "callees": return this.index.callees(file, lookup.symbol);
                case "callers": return this.index.callers(file, lookup.symbol);
                case "method_facts": {
                    const entry = this.index.method(file, lookup.symbol);
                    return entry ? [entry] : [];
                }
                default: return [];
            }
        };
        if (lookup.tool === "decisions_for") {
            for (const d of this.decisions.filter(d => d.source.symbol === lookup.symbol &&
                this.index.relative(d.source.file) === this.index.relative(file) && SEEN_STATUS.has(d.status)).slice(-3)) {
                found.push({
                    text: ("Remembered requirement for " + lookup.symbol.split("#").pop() + " [" + d.status + "]: " +
                        (d.requirement ?? d.reason)).slice(0, 160),
                    source: { kind: "decision", relationship: "decision", file: d.source.file, symbol: d.source.symbol,
                        decisionId: d.id, decisionKey: semanticDecisionKey(d), cited: [] }
                });
            }
        } else {
            if (lookup.tool === "method_facts" && lookup.symbol === target.symbol) {
                return { ok: false, added: 0, note: "The anchor's own facts are already supplied." };
            }
            entries = resolve();
            // Verify (and possibly refresh) every linked file, then resolve again: a refresh replaces entries.
            const files = [...new Set(entries.slice(0, MAX_ENTRIES_PER_LOOKUP).map(e => e.file))];
            const verified = new Set<string>();
            for (const f of files) if (await this.fresh(f)) verified.add(f);
            if (this.isFresh) entries = resolve().filter(e => verified.has(e.file));
            if (files.length && !entries.length) {
                return { ok: false, added: 0, note: "Linked file(s) could not be verified current; skipped." };
            }
        }
        for (const entry of entries.slice(0, MAX_ENTRIES_PER_LOOKUP)) {
            const source: InvestigatedSource = { kind: "method", relationship: relation, file: entry.file,
                symbol: entry.method.symbol, ...(lookup.symbol === target.symbol ? {} : { via: { file, symbol: lookup.symbol } }),
                methodFingerprint: methodFingerprint(entry.method),
                facts: semanticFacts(entry.method), cited: [] };
            for (const text of relatedFacts(entry, relation)) found.push({ text, source });
            // A neighbour's neighbourhood stays reachable for this anchor only, and stays bounded.
            if (neighbors.size < MAX_NEIGHBORS && !neighbors.has(entry.method.symbol)) neighbors.set(entry.method.symbol, entry.file);
        }
        const store = this.extra.get(lookup.anchor)!;
        let added = 0;
        for (const item of found) {
            if (store.length >= MAX_EXTRA_PER_ANCHOR || added >= (options.maxAdded ?? MAX_EXTRA_PER_ANCHOR)) break;
            if (!store.some(existing => existing.text === item.text)) { store.push(item); added++; }
        }
        return { ok: added > 0, added, note: added ? "Added " + added + " fact(s)." : "No new facts." };
    }
    private async findData(lookup: Lookup, file: string): Promise<LookupOutcome> {
        const key=lookup.query!;
        const anchor=this.anchors.find(a=>a.id===lookup.anchor)!;
        const mode=lookup.tool==="data_readers" ? "read" : lookup.tool==="data_writers" ? "write" : "all";
        const resolve = () => {
            const matches=this.index.dataUsers(key,mode).filter(e=>!(e.file===anchor.file && e.method.symbol===anchor.symbol))
                .sort((a,b)=>Number(b.method.dataAccesses?.some(a=>a.key===key && a.kind==="accessor-candidate"))-
                    Number(a.method.dataAccesses?.some(a=>a.key===key && a.kind==="accessor-candidate")));
            // Give both a reader and a writer a chance before filling remaining slots.
            const reader=matches.find(e=>e.method.dataAccesses?.some(a=>a.key===key && a.mode!=="WRITE"));
            const writer=matches.find(e=>e.method.dataAccesses?.some(a=>a.key===key && a.mode!=="READ") && e!==reader);
            return [...new Set([reader,writer,...matches].filter((e): e is MethodEntry=>!!e))].slice(0,3);
        };
        const verified = new Set<string>();
        for (const f of new Set(resolve().map(e=>e.file))) if (await this.fresh(f)) verified.add(f);
        const store=this.extra.get(lookup.anchor)!;
        const neighbors=this.allowed.get(lookup.anchor)!;
        let added=0;
        for (const entry of resolve().filter(e=>verified.has(e.file))) {
            const source: InvestigatedSource={kind:"method",relationship:"data",dataKey:key,file:entry.file,
                symbol:entry.method.symbol,methodFingerprint:methodFingerprint(entry.method),
                ...(file===anchor.file && lookup.symbol===anchor.symbol ? {} : {via:{file,symbol:lookup.symbol}}),
                facts:dataSemanticFacts(entry.method,key),cited:[]};
            const relevant=(entry.method.dataAccesses ?? []).filter(a=>a.key===key);
            for (const access of relevant.slice(0,2)) {
                if (added>=4 || store.length>=MAX_EXTRA_PER_ANCHOR) break;
                const text="Related data "+shortName(entry)+": "+dataAccessFact(access);
                if (store.some(x=>x.text===text && x.source.file===entry.file && x.source.symbol===entry.method.symbol)) continue;
                store.push({text,source}); added++;
            }
            if (neighbors.size<MAX_NEIGHBORS && !neighbors.has(entry.method.symbol)) neighbors.set(entry.method.symbol,entry.file);
        }
        return {ok:added>0,added,note:added?"Added "+added+" data property candidate fact(s).":"No current data candidates."};
    }

    private async findReferences(lookup: Lookup, file: string, typedOnly: boolean): Promise<LookupOutcome> {
        const query = lookup.query!;
        const anchor = this.anchors.find(a => a.id === lookup.anchor)!;
        const resolve = () => this.index.references(file, lookup.symbol, query, MAX_ENTRIES_PER_LOOKUP, typedOnly);
        // Re-resolve after freshness checks rather than retaining stale method snapshots.
        const candidates = resolve();
        const verified = new Set<string>();
        for (const f of new Set(candidates.map(hit => hit.entry.file))) {
            if (await this.fresh(f)) verified.add(f);
        }
        const hits = resolve().filter(hit => verified.has(hit.entry.file));
        const store = this.extra.get(lookup.anchor)!;
        const neighbors = this.allowed.get(lookup.anchor)!;
        let added = 0;
        for (const hit of hits) {
            const entry = hit.entry;
            // Don't treat the original anchor itself as an investigated dependency.
            if (entry.file === anchor.file && entry.method.symbol === anchor.symbol) continue;
            const source: InvestigatedSource = {kind:"method", relationship:"reference", referenceName:query,
                referenceMatch:hit.match, file:entry.file, symbol:entry.method.symbol,
                ...(lookup.symbol === anchor.symbol && file === anchor.file ? {} : {via:{file,symbol:lookup.symbol}}),
                methodFingerprint:methodFingerprint(entry.method), facts:referenceSemanticFacts(entry.method,query), cited:[]};
            const prefix = "Related reference " + shortName(entry) + ": ";
            const callLabels = new Set(hit.calls.map(call => call.name));
            // Prioritize context around the exact matching call, not unrelated calls in that method.
            const contexts = source.facts!.filter(fact => fact.startsWith("Call context: ") &&
                [...callLabels].some(label => fact.startsWith("Call context: " + label + " ·")));
            const occurrences = hit.calls.map(call => "Lexical call " + call.ordinal + ": " + call.name +
                " (" + hit.match + ")");
            const facts = [...contexts.slice(0,1), ...occurrences].slice(0, MAX_REFERENCE_FACTS_PER_METHOD);
            let retained = false;
            for (const fact of facts) {
                if (store.length >= MAX_EXTRA_PER_ANCHOR) break;
                const text = (prefix + fact).slice(0,160);
                if (store.some(previous => previous.text === text && previous.source.file === source.file &&
                    previous.source.symbol === source.symbol)) continue;
                store.push({text,source}); added++; retained = true;
            }
            if (retained && (neighbors.has(entry.method.symbol) || neighbors.size < MAX_NEIGHBORS) &&
                (!neighbors.has(entry.method.symbol) || neighbors.get(entry.method.symbol) === entry.file)) {
                neighbors.set(entry.method.symbol,entry.file);
            }
        }
        return {ok:added>0, added, note: added
            ? "Added " + added + " reference fact(s); candidate relations only."
            : "No current reference evidence added."};
    }

}
