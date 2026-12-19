import path from "node:path";
import { DISCOVERY_PATTERN, methodFingerprint } from "../discovery/DiscoveryEvidence.js";
import { semanticFacts } from "../semantic/SemanticEvidence.js";
const MAX_TARGETS = 12;
const MAX_DEPTH = 2;
const methodKey = (file, symbol) => JSON.stringify([file, symbol]);
export function eligibleDecision(d) {
    return d.status === "accepted" && d.condition === null &&
        Boolean(d.source.patternId === DISCOVERY_PATTERN || d.semanticBaseline) &&
        Boolean(d.reason?.trim());
}
/** The graph is a conservative candidate graph, not Java symbol resolution. */
export class DependencyIndex {
    root;
    sources = new Map();
    methods = new Map();
    lookup = new Map();
    varargs = new Set();
    decisionToFiles = new Map();
    fileToDecisions = new Map();
    constructor(root, sources) {
        this.root = root;
        for (const source of sources)
            this.add(source);
        this.rebuildMethods();
    }
    relative(file) {
        const relative = path.relative(this.root, path.resolve(this.root, file));
        if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
            return;
        return relative.split(path.sep).join("/");
    }
    add(source) {
        const file = this.relative(source.filePath);
        if (file)
            this.sources.set(file, source);
    }
    update(source) {
        this.add(source);
        this.rebuildMethods();
    }
    rebuildMethods() {
        this.methods.clear();
        this.lookup.clear();
        this.varargs.clear();
        for (const [file, source] of this.sources) {
            for (const link of source.methodLinks ?? []) {
                const matches = source.methods.filter(m => m.symbol === link.symbol);
                if (matches.length !== 1)
                    continue;
                const entry = { file, method: matches[0], links: link };
                const key = methodKey(file, link.symbol);
                const name = link.ownerType + "#" + link.methodName;
                if (link.varargs)
                    this.varargs.add(name);
                const signature = name + "/" + link.arity;
                const entries = this.lookup.get(signature) ?? [];
                entries.push(entry);
                this.lookup.set(signature, entries);
                this.methods.set(key, entry);
            }
        }
    }
    method(file, symbol) {
        const relative = this.relative(file);
        return relative ? this.methods.get(methodKey(relative, symbol)) : undefined;
    }
    contentFingerprint(file) {
        const relative = this.relative(file);
        return relative ? this.sources.get(relative)?.contentFingerprint : undefined;
    }
    targets(file, symbol) {
        const anchor = this.method(file, symbol);
        if (!anchor)
            return [];
        const visited = new Set([methodKey(anchor.file, anchor.method.symbol)]);
        const queue = [{ entry: anchor, depth: 0, chain: anchor.method.symbol, files: [anchor.file] }];
        const targets = [];
        while (queue.length && targets.length < MAX_TARGETS) {
            const next = queue.shift();
            if (next.depth >= MAX_DEPTH)
                continue;
            for (const call of next.entry.links.calls) {
                const name = call.targetType + "#" + call.methodName;
                if (this.varargs.has(name))
                    continue;
                const matches = this.lookup.get(name + "/" + call.arity);
                // Do not guess between overloads or interface implementations.
                if (matches?.length !== 1 || matches[0].method.hasBody !== true)
                    continue;
                const target = matches[0];
                const key = methodKey(target.file, target.method.symbol);
                if (visited.has(key))
                    continue;
                visited.add(key);
                const relationship = next.chain + " -> " + target.method.symbol;
                const files = [...new Set([...next.files, target.file])];
                if (target.file !== anchor.file)
                    targets.push({ ...target, relationship, contextFiles: files });
                queue.push({ entry: target, depth: next.depth + 1, chain: relationship, files });
                if (targets.length >= MAX_TARGETS)
                    break;
            }
        }
        return targets;
    }
    capture(file, symbol) {
        return this.targets(file, symbol).map(t => ({
            file: t.file, symbol: t.method.symbol, relationship: t.relationship,
            methodFingerprint: methodFingerprint(t.method), facts: semanticFacts(t.method)
        }));
    }
    rebuildDecisions(decisions) {
        this.decisionToFiles.clear();
        this.fileToDecisions.clear();
        for (const d of decisions.filter(eligibleDecision)) {
            const anchor = this.relative(d.source.file);
            if (!anchor)
                continue;
            const files = new Set([anchor]);
            for (const t of this.targets(anchor, d.source.symbol))
                files.add(t.file);
            // Preserve previously associated files even if an edge disappears.
            for (const t of d.dependencies ?? []) {
                const file = this.relative(t.file);
                if (file)
                    files.add(file);
            }
            this.decisionToFiles.set(d.id, files);
            for (const file of files) {
                const ids = this.fileToDecisions.get(file) ?? new Set();
                ids.add(d.id);
                this.fileToDecisions.set(file, ids);
            }
        }
    }
    affected(file) {
        const relative = this.relative(file);
        return new Set(relative ? this.fileToDecisions.get(relative) : []);
    }
}
