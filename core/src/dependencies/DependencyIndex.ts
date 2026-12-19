import path from "node:path";
import type { SourceFacts, MethodFacts, MethodLinks } from "../models/Analysis.js";
import type { Decision, DecisionDependency } from "../models/Decision.js";
import { DISCOVERY_PATTERN, methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import { semanticFacts } from "../semantic/SemanticEvidence.js";

type MethodEntry = { file: string; method: MethodFacts; links: MethodLinks };
type Target = MethodEntry & { relationship: string; contextFiles: string[] };
const MAX_TARGETS = 12;
const MAX_DEPTH = 2;
const methodKey = (file: string, symbol: string) => JSON.stringify([file,symbol]);

export function eligibleDecision(d: Decision): boolean {
    return d.status === "accepted" && d.condition === null &&
        Boolean(d.source.patternId === DISCOVERY_PATTERN || d.semanticBaseline) &&
        Boolean(d.reason?.trim());
}

/** The graph is a conservative candidate graph, not Java symbol resolution. */
export class DependencyIndex {
    private readonly sources = new Map<string,SourceFacts>();
    private readonly methods = new Map<string,MethodEntry>();
    private readonly lookup = new Map<string,MethodEntry[]>();
    private readonly varargs = new Set<string>();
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

    update(source: SourceFacts): void {
        this.add(source);
        this.rebuildMethods();
    }

    private rebuildMethods(): void {
        this.methods.clear();
        this.lookup.clear();
        this.varargs.clear();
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
            }
        }
    }

    method(file: string, symbol: string): MethodEntry | undefined {
        const relative = this.relative(file);
        return relative ? this.methods.get(methodKey(relative,symbol)) : undefined;
    }

    contentFingerprint(file: string): string | null | undefined {
        const relative = this.relative(file);
        return relative ? this.sources.get(relative)?.contentFingerprint : undefined;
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
                if (matches?.length !== 1 || matches[0].method.hasBody !== true) continue;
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
            methodFingerprint:methodFingerprint(t.method),facts:semanticFacts(t.method)
        }));
    }

    rebuildDecisions(decisions: Decision[]): void {
        this.decisionToFiles.clear();
        this.fileToDecisions.clear();
        for (const d of decisions.filter(eligibleDecision)) {
            const anchor = this.relative(d.source.file);
            if (!anchor) continue;
            const files = new Set([anchor]);
            for (const t of this.targets(anchor,d.source.symbol)) files.add(t.file);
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
