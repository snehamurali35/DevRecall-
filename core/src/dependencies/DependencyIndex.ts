import path from "node:path";
import type { SourceFacts, MethodFacts, MethodLinks } from "../models/Analysis.js";
import type { Decision, DecisionDependency } from "../models/Decision.js";
import { DISCOVERY_PATTERN, methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import { dataKeysOf, validDataKey } from "../semantic/BusinessFacts.js";
import { semanticFacts, dataSemanticFacts, wholeShape } from "../semantic/SemanticEvidence.js";
import { VALUES_SHOWN, constantFact } from "../semantic/ShownValues.js";

/** Relationship of a decision to a constant in another file, followed by the name the method uses. */
export const CONSTANT_PREFIX = "constant:";

export type MethodEntry = { file: string; method: MethodFacts; links: MethodLinks };
export type FunctionReference = {
    entry: MethodEntry;
    calls: {name: string; ordinal: number}[];
    match: "declared-type-candidate" | "same-name-candidate";
};
const callName = (call: string) => call.split(".").pop() ?? "";
/**
 * Names so common (collections, Object, streams, logging) that matching them by name alone says
 * nothing about a relationship. They can still match when the receiver's declared type agrees.
 * Persistence verbs such as save/update/delete are deliberately not listed.
 */
const GENERIC_NAMES = new Set([
    "add","addAll","append","apply","accept","build","clear","clone","close","collect","contains","containsKey",
    "copy","count","debug","entrySet","equals","equalsIgnoreCase","error","filter","flush","forEach","format",
    "get","getClass","getKey","getValue","hasNext","hashCode","ifPresent","info","is","isEmpty","isPresent",
    "iterator","join","keySet","length","limit","log","map","max","min","next","of","ofNullable","orElse",
    "orElseGet","orElseThrow","peek","print","printf","println","put","putAll","read","reduce","remove","requireNonNull",
    "run","set","size","sort","split","startsWith","endsWith","stream","substring","sum","toList","toString",
    "trace","trim","valueOf","values","warn","write"
]);
export const isGenericName = (name: string) => GENERIC_NAMES.has(name);
const validName = (name: string) => /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(name);
type Target = MethodEntry & { relationship: string; contextFiles: string[] };
const MAX_TARGETS = 12;
const MAX_DEPTH = 2;
const methodKey = (file: string, symbol: string) => JSON.stringify([file,symbol]);

export function eligibleDecision(d: Decision): boolean {
    return d.status === "accepted" && d.condition === null &&
        Boolean(d.source.patternId === DISCOVERY_PATTERN || d.semanticBaseline) &&
        Boolean(d.reason?.trim());
}

/** A repository method has no body, but its @Query is what it does. */
const reviewable = (method: MethodFacts) => method.hasBody === true || Boolean(method.annotationValues?.length);

/** The graph is a conservative candidate graph, not Java symbol resolution. */
export class DependencyIndex {
    private readonly sources = new Map<string,SourceFacts>();
    private readonly methods = new Map<string,MethodEntry>();
    private readonly lookup = new Map<string,MethodEntry[]>();
    private readonly varargs = new Set<string>();
    // Exact AST call names, including calls the declared-type resolver could not link.
    private readonly referencesByName = new Map<string, Map<string, FunctionReference>>();
    private readonly usersByDataKey = new Map<string,Map<string,MethodEntry>>();
    readonly decisionToFiles = new Map<string,Set<string>>();
    readonly fileToDecisions = new Map<string,Set<string>>();

    constructor(readonly root: string, sources: SourceFacts[]) {
        for (const source of sources) this.add(source);
        this.rebuildMethods();
    }

    relative(file: string): string | undefined {
        const relative = path.relative(this.root,path.resolve(this.root,file));
        if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return;
        return relative.split(path.sep).join("/");
    }

    private add(source: SourceFacts): void {
        const file = this.relative(source.filePath);
        if (file) this.sources.set(file,source);
    }

    /** The file as it was last indexed. */
    source(file: string): SourceFacts | undefined {
        const relative = this.relative(file);
        return relative ? this.sources.get(relative) : undefined;
    }

    /** All files as they were last indexed, by their path in the project. */
    allSources(): [string, SourceFacts][] {
        return [...this.sources];
    }

    /** The file that declares a type, by its name. */
    sourceOf(type: string): SourceFacts | undefined {
        const found = [...this.sources].filter(([file]) => file.split("/").pop() === type + ".java");
        return found.length === 1 ? found[0]![1] : undefined;
    }

    update(source: SourceFacts): void {
        this.add(source);
        this.rebuildMethods();
    }

    private rebuildMethods(): void {
        this.methods.clear();
        this.lookup.clear();
        this.varargs.clear();
        this.referencesByName.clear();
        this.usersByDataKey.clear();
        for (const [file,source] of this.sources) {
            for (const link of source.methodLinks ?? []) {
                const matches = source.methods.filter(m => m.symbol === link.symbol);
                if (matches.length !== 1) continue;
                const entry = {file,method:matches[0],links:link};
                const key = methodKey(file,link.symbol);
                const name = link.ownerType + "#" + link.methodName;
                if (link.varargs) this.varargs.add(name);
                const signature = name + "/" + link.arity;
                const entries = this.lookup.get(signature) ?? [];
                entries.push(entry);
                this.lookup.set(signature,entries);
                this.methods.set(key,entry);
                if (entry.method.hasBody !== true) continue;
                for (const dataKey of dataKeysOf(entry.method)) {
                    const users = this.usersByDataKey.get(dataKey) ?? new Map<string,MethodEntry>();
                    users.set(key,entry);
                    this.usersByDataKey.set(dataKey,users);
                }
                for (const [ordinal, call] of entry.method.calls.entries()) {
                    const name = callName(call);
                    if (!validName(name)) continue;
                    const bucket = this.referencesByName.get(name) ?? new Map<string, FunctionReference>();
                    const hit: FunctionReference = bucket.get(key) ?? {entry, calls: [], match: "same-name-candidate"};
                    hit.calls.push({name: call, ordinal: ordinal + 1});
                    bucket.set(key, hit);
                    this.referencesByName.set(name, bucket);
                }
            }
        }
    }

    method(file: string, symbol: string): MethodEntry | undefined {
        const relative = this.relative(file);
        return relative ? this.methods.get(methodKey(relative,symbol)) : undefined;
    }

    allMethods(): MethodEntry[] {
        return [...this.methods.values()];
    }

    contentFingerprint(file: string): string | null | undefined {
        const relative = this.relative(file);
        return relative ? this.sources.get(relative)?.contentFingerprint : undefined;
    }

    private resolveCall(call: { targetType: string; methodName: string; arity: number }): MethodEntry | undefined {
        const name = call.targetType + "#" + call.methodName;
        if (this.varargs.has(name)) return undefined;
        const matches = this.lookup.get(name + "/" + call.arity);
        // Same rule as targets(): never guess between overloads or implementations.
        return matches?.length === 1 ? matches[0] : undefined;
    }

    /** Direct callees under the conservative resolution rule; includes same-file methods. */
    callees(file: string, symbol: string): MethodEntry[] {
        const anchor = this.method(file,symbol);
        if (!anchor) return [];
        const seen = new Set([methodKey(anchor.file,anchor.method.symbol)]);
        const result: MethodEntry[] = [];
        for (const call of anchor.links.calls) {
            const target = this.resolveCall(call);
            if (!target) continue;
            const key = methodKey(target.file,target.method.symbol);
            if (seen.has(key)) continue;
            seen.add(key);
            result.push(target);
        }
        return result;
    }

    /** Direct callers: the reverse of callees(). Conservative; may omit callers. */
    callers(file: string, symbol: string): MethodEntry[] {
        const anchor = this.method(file,symbol);
        if (!anchor) return [];
        const wanted = methodKey(anchor.file,anchor.method.symbol);
        const result: MethodEntry[] = [];
        for (const entry of this.methods.values()) {
            if (methodKey(entry.file,entry.method.symbol) === wanted) continue;
            if (entry.links.calls.some(call => {
                const target = this.resolveCall(call);
                return target !== undefined && methodKey(target.file,target.method.symbol) === wanted;
            })) result.push(entry);
        }
        return result;
    }

    /** Only names observed in the selected method may be searched; never accept arbitrary source queries. */
    referenceQueries(file: string, symbol: string): string[] {
        const entry = this.method(file,symbol);
        if (!entry) return [];
        return [...new Set([entry.links.methodName, ...entry.method.calls.map(callName)])]
            .filter(validName).slice(0, 10);
    }

    /** Observed names that currently have at least one candidate under the same rules as references(). */
    referenceQueriesWithHits(file: string, symbol: string): string[] {
        return this.referenceQueries(file,symbol).filter(name => this.references(file,symbol,name,1).length > 0);
    }

    /** True when another method calls an observed name on the same declared type and arity. */
    hasTypedReferences(file: string, symbol: string): boolean {
        return this.referenceQueries(file,symbol).some(name => this.references(file,symbol,name,1,true).length > 0);
    }

    /**
     * Project-wide AST call-site lookup. Exact name match (not a substring or runtime
     * dispatch claim). Prefer declared-type/arity candidates and identical call
     * spellings; retain unresolved same-name candidates for exploratory retrieval, except for
     * generic names, which only match on a declared type. `typedOnly` drops all same-name matches.
     */
    references(file: string, symbol: string, name: string, limit = 3, typedOnly = false): FunctionReference[] {
        const origin = this.method(file,symbol);
        if (!origin || !this.referenceQueries(file,symbol).includes(name) || limit <= 0) return [];
        const ownKey = methodKey(origin.file, origin.method.symbol);
        const originCalls = origin.links.calls.filter(call => call.methodName === name);
        const spellings = new Set(origin.method.calls.filter(call => callName(call) === name));
        const expected = name === origin.links.methodName
            ? [{targetType: origin.links.ownerType, arity: origin.links.arity}, ...originCalls]
            : originCalls;
        const matches = [...(this.referencesByName.get(name)?.entries() ?? [])]
            .filter(([key]) => key !== ownKey)
            .map(([, hit]) => {
                const typed = hit.entry.links.calls.some(call => call.methodName === name &&
                    expected.some(target => call.targetType === target.targetType && call.arity === target.arity));
                const spelling = hit.calls.some(call => spellings.has(call.name));
                const match: FunctionReference["match"] = typed ? "declared-type-candidate" : "same-name-candidate";
                const sameDirectory = path.posix.dirname(hit.entry.file) === path.posix.dirname(origin.file);
                return {...hit, match, score: (typed ? 4 : 0) + (spelling ? 2 : 0) + (hit.entry.file !== origin.file ? 1 : 0) +
                    (sameDirectory ? 1 : 0)};
            }).filter(hit => hit.match === "declared-type-candidate" || (!typedOnly && !isGenericName(name))).sort((a,b) => b.score - a.score || a.entry.file.localeCompare(b.entry.file) ||
                a.entry.method.symbol.localeCompare(b.entry.method.symbol));
        return matches.slice(0, Math.min(limit, 8)).map(({entry,calls,match}) => ({entry,calls,match}));
    }

    dataQueries(file: string, symbol: string): string[] {
        const entry = this.method(file,symbol);
        return entry ? dataKeysOf(entry.method) : [];
    }
    dataUsers(key: string, mode: "all" | "read" | "write" = "all"): MethodEntry[] {
        if (!validDataKey(key)) return [];
        return [...(this.usersByDataKey.get(key)?.values() ?? [])].filter(entry => (entry.method.dataAccesses ?? [])
            .some(a=>a.key===key && (mode==="all" || (mode==="read" ? a.mode!=="WRITE" : a.mode!=="READ"))));
    }
    dataTargets(decision: Decision): Target[] {
        const anchor = this.method(decision.source.file,decision.source.symbol);
        if (!anchor) return [];
        const targets = new Map<string,Target>();
        for (const key of decision.dataKeys ?? []) {
            for (const entry of this.dataUsers(key)) {
                if (entry.file===anchor.file && entry.method.symbol===anchor.method.symbol) continue;
                const id = methodKey(entry.file,entry.method.symbol);
                if (!targets.has(id)) targets.set(id,{...entry,relationship:"investigated:data:"+key,
                    contextFiles:[...new Set([anchor.file,entry.file])]});
            }
        }
        return [...targets.values()];
    }
    captureData(decision: Decision): DecisionDependency[] {
        return this.dataTargets(decision).slice(0,MAX_TARGETS).map(t=>({
            file:t.file,symbol:t.method.symbol,relationship:t.relationship,
            methodFingerprint:methodFingerprint(t.method),
            facts:[...new Set((decision.dataKeys ?? []).flatMap(key=>dataSemanticFacts(t.method,key)))],...wholeShape(t.method)
        }));
    }

    targets(file: string, symbol: string): Target[] {
        const anchor = this.method(file,symbol);
        if (!anchor) return [];
        const visited = new Set([methodKey(anchor.file,anchor.method.symbol)]);
        const queue = [{entry:anchor,depth:0,chain:anchor.method.symbol,files:[anchor.file]}];
        const targets: Target[] = [];
        while (queue.length && targets.length < MAX_TARGETS) {
            const next = queue.shift()!;
            if (next.depth >= MAX_DEPTH) continue;
            for (const call of next.entry.links.calls) {
                const name = call.targetType + "#" + call.methodName;
                if (this.varargs.has(name)) continue;
                const matches = this.lookup.get(name + "/" + call.arity);
                // Do not guess between overloads or interface implementations.
                if (matches?.length !== 1 || !reviewable(matches[0].method)) continue;
                const target = matches[0];
                const key = methodKey(target.file,target.method.symbol);
                if (visited.has(key)) continue;
                visited.add(key);
                const relationship = next.chain + " -> " + target.method.symbol;
                const files = [...new Set([...next.files,target.file])];
                if (target.file !== anchor.file) targets.push({...target,relationship,contextFiles:files});
                queue.push({entry:target,depth:next.depth+1,chain:relationship,files});
                if (targets.length >= MAX_TARGETS) break;
            }
        }
        return targets;
    }

    capture(file: string, symbol: string): DecisionDependency[] {
        return this.targets(file,symbol).map(t => ({
            file:t.file,symbol:t.method.symbol,relationship:t.relationship,
            methodFingerprint:methodFingerprint(t.method),facts:semanticFacts(t.method),...wholeShape(t.method)
        }));
    }

    constant(key: string): { file: string; value: string } | undefined {
        for (const [file,source] of this.sources) {
            const found = source.constants?.find(item => item.key === key);
            if (found) return {file,value:found.value};
        }
        return undefined;
    }

    /** Constants the method takes from other files. Their value is recorded, so a later change can be seen. */
    captureConstants(file: string, symbol: string): DecisionDependency[] {
        return (this.method(file,symbol)?.method.constants ?? []).flatMap(use => {
            const found = use.value === null ? this.constant(use.key) : undefined;
            return found ? [{file:found.file,symbol:use.key,relationship:CONSTANT_PREFIX+use.name,
                methodFingerprint:"constant",facts:[constantFact(use.name,found.value),VALUES_SHOWN]}] : [];
        });
    }

    rebuildDecisions(decisions: Decision[]): void {
        this.decisionToFiles.clear();
        this.fileToDecisions.clear();
        for (const d of decisions.filter(eligibleDecision)) {
            const anchor = this.relative(d.source.file);
            if (!anchor) continue;
            const files = new Set([anchor]);
            for (const t of [...this.targets(anchor,d.source.symbol),...this.dataTargets(d)]) files.add(t.file);
            // Preserve previously associated files even if an edge disappears.
            for (const t of d.dependencies ?? []) {
                const file = this.relative(t.file);
                if (file) files.add(file);
            }
            this.decisionToFiles.set(d.id,files);
            for (const file of files) {
                const ids = this.fileToDecisions.get(file) ?? new Set<string>();
                ids.add(d.id);
                this.fileToDecisions.set(file,ids);
            }
        }
    }

    affected(file: string): Set<string> {
        const relative = this.relative(file);
        return new Set(relative ? this.fileToDecisions.get(relative) : []);
    }
}
