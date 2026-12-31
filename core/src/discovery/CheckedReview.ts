import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { DependencyIndex, MethodEntry } from "../dependencies/DependencyIndex.js";
import type { AnalyzerOutput, MethodFacts, SourceFacts } from "../models/Analysis.js";
import type { Decision } from "../models/Decision.js";
import type { SemanticReviewJob, SemanticReviewPlan } from "../semantic/SemanticEvidence.js";
import { semanticDecisionKey, semanticFacts } from "../semantic/SemanticEvidence.js";
import type { SemanticReviewResult } from "../semantic/SemanticReviewService.js";
import { blockOf, fileOf, guards, judge, methodName, methodOf, projectOf, rowOf, type CodeCheck, type Judgement, type Project, type SavedCheck } from "./CodeChecks.js";
import { DISCOVERY_PATTERN, discoveryFingerprint, isQuestionReviewed, methodFingerprint } from "./DiscoveryEvidence.js";
import { readOpenQuestions, wantedDone, type OpenAnswer, type OpenQuestion } from "./OpenQuestions.js";
import type { ProbeOptions } from "./MethodProbe.js";

/** How much code the model reads at once. More does not fit next to the instructions. */
const MAX_CODE = 9000, MAX_OWN = 6000;

/** The project as the checks read it. Files of the same name are told apart by their folder. Tests describe the code and do not take care of anything in it. */
function projectFrom(index: DependencyIndex): { project: Project; nameOf: Map<string, string>; fileNamed: Map<string, string> } {
    const sources = index.allSources().filter(([file, source]) => source.code && !/(?:^|\/)src\/test\//.test(file)), base = (file: string) => file.split("/").pop()!.replace(/\.java$/, ""), count = new Map<string, number>();
    for (const [file] of sources) count.set(base(file), (count.get(base(file)) ?? 0) + 1);
    const nameOf = new Map(sources.map(([file]) => [file, count.get(base(file))! > 1 ? file.replace(/\.java$/, "") : base(file)]));
    return { project: projectOf(sources.map(([file, source]) => ({ name: nameOf.get(file)!, code: source.code! }))), nameOf, fileNamed: new Map([...nameOf].map(([file, name]) => [name, file])) };
}

/** Lines that are new, or that stand under fewer conditions than before. */
export function changedLines(main: string, project: Project, before: string | undefined): string[] {
    const ids = project.order.get(main) ?? [];
    if (before === undefined) return ids;
    const old = projectOf([{ name: main, code: before }]), left = new Map<string, string[][]>();
    for (const id of old.order.get(main) ?? []) left.set(rowOf(id, old), [...left.get(rowOf(id, old)) ?? [], guards(id, old)]);
    return ids.filter(id => {
        const twins = left.get(rowOf(id, project)), now = guards(id, project);
        if (!twins?.length) return true;
        const at = Math.max(0, twins.findIndex(twin => twin.join() === now.join())), [twin] = twins.splice(at, 1);
        return twin!.some(condition => !now.includes(condition));
    });
}

/** The files the model has to see to follow what the saved one leads to, the closest first. */
function shownFiles(index: DependencyIndex, file: string, methods: MethodFacts[], project: Project, nameOf: Map<string, string>, changed: string[]): { files: string[]; visible: Set<string> } {
    const main = nameOf.get(file)!, size = (ids: string[]) => ids.reduce((sum, id) => sum + rowOf(id, project).length + id.length + 6, 0), own = project.order.get(main) ?? [], score = new Map<string, number>();
    const near = (other: string | undefined, points: number) => { const name = other && nameOf.get(other); if (name && name !== main) score.set(name, (score.get(name) ?? 0) + points); };
    const entries = (list: MethodEntry[], points: number) => new Set(list.map(entry => entry.file)).forEach(other => near(other, points));
    for (const { symbol, dataAccesses } of methods) { entries(index.callers(file, symbol), 4); entries(index.callees(file, symbol), 2); entries([...new Set((dataAccesses ?? []).map(access => access.key))].flatMap(key => index.dataUsers(key)), 2); }
    const states = [...new Set(own.flatMap(id => /\.set\w+\("([^"]+)"\)/.exec(rowOf(id, project))?.[1] ?? []))], types = new Set(own.flatMap(id => rowOf(id, project).match(/\b[A-Z]\w+/g) ?? []));
    for (const [other, name] of nameOf) { const rows = (project.order.get(name) ?? []).map(id => rowOf(id, project)); if (states.some(state => rows.some(row => row.includes(`"${state}"`)))) near(other, 5); if (types.has(name.split("/").pop()!)) near(other, 1); }
    const inMethods = new Set((project.methods.size ? own : []).filter(id => methodOf(id, project))), wanted = new Set(changed.flatMap(id => { const start = methodOf(id, project); return start ? blockOf(start, project) : [id]; }));
    let visible = size(own) > MAX_OWN ? own.filter(id => !inMethods.has(id) || wanted.has(id)) : own, room = MAX_CODE - size(visible);
    const all = [...project.order.keys()].filter(name => name !== main), files = [main], small = size(all.flatMap(name => project.order.get(name)!)) <= room;
    for (const name of [...all].sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0))) {
        const ids = project.order.get(name)!;
        if (!small && !score.has(name) || size(ids) > room) continue;
        files.push(name); visible = [...visible, ...ids]; room -= size(ids);
    }
    return { files, visible: new Set(visible) };
}

const evidenceOf = (ids: string[], project: Project, fileNamed: Map<string, string>) => ids.map(id => ({ file: fileNamed.get(fileOf(id))!, code: rowOf(id, project) }));
const TODAY: Record<string, string> = { holds: "The code does this today.", "not built yet": "Not in the code yet. You are only warned once it was there and is taken out again.", broken: "Not in the code yet.", unclear: "DevRecall can't tell whether the code does this today." };

export interface CheckedFindings { questions: GeneratedQuestion[]; facts: Decision[] }

/** Questions about what the code of a saved file leaves open, and the clear rules that are recorded without asking. */
export async function checkedQuestions(provider: AIProvider, index: DependencyIndex, output: AnalyzerOutput, root: string, readme: string, { before, only, superseded, onStep }: ProbeOptions, limit = 3): Promise<CheckedFindings> {
    const source = output.analysis.sourceFacts!, file = index.relative(source.filePath)!, { project, nameOf, fileNamed } = projectFrom(index), main = nameOf.get(file);
    const methods = source.methods.filter(method => method.hasBody !== false && (!only || only.has(method.symbol)));
    if (!main || !methods.length) return { questions: [], facts: [] };
    const of = (line: string) => methodAt(line, project, source), asked = (line: string) => { const method = of(line); return !method || !only || only.has(method.symbol); };
    let changed = changedLines(main, project, before?.code).filter(asked);
    // While a warning was open, only the methods were kept as they were, not the text of the file.
    if (before) { const kept = new Map(before.methods.map(method => [method.symbol, discoveryFingerprint(method)])), hidden = methods.filter(method => kept.has(method.symbol) && kept.get(method.symbol) !== discoveryFingerprint(method)); changed = [...new Set([...changed, ...project.order.get(main)!.filter(id => { const method = of(id); return method && hidden.includes(method) && !changed.some(other => of(other) === method); })])]; }
    if (!changed.length) changed = project.order.get(main)!.filter(asked);
    const here = output.memory.decisions.filter(d => index.relative(path.resolve(root, d.source.file)) === file), accepted = here.filter(d => d.status === "accepted");
    const { files, visible } = shownFiles(index, file, methods, project, nameOf, changed);
    const { rules, questions, left } = await readOpenQuestions(provider, project, { files, visible, changed, readme, max: Math.min(3, limit), ...(superseded ? { stop: superseded } : {}), note: text => console.log("DevRecall: question " + text),
        decided: { rules: accepted.map(d => d.requirement ?? d.reason), checks: accepted.flatMap(d => d.check?.checks ?? []), keys: new Set(here.filter(d => ["accepted", "dismissed"].includes(d.status)).flatMap(d => d.considerationId?.startsWith("discovery:") ? [d.considerationId.slice(10)] : [])) } });
    for (const text of left) console.log("DevRecall: left out: " + text);
    onStep?.({ method: main, question: "What does the code leave open?", outcome: `${rules.length} clear rule(s) recorded, ${questions.length} question(s), ${left.length} left out.` });

    const known = new Set(output.memory.decisions.filter(d => ["accepted", "observed"].includes(d.status)).flatMap(d => d.check ? [JSON.stringify(d.check.checks)] : []));
    const facts = rules.filter(rule => !known.has(JSON.stringify(rule.checks))).flatMap(({ rule, line, evidence, checks }): Decision[] => {
        const method = of(line) ?? source.methods.find(item => item.hasBody);
        return method ? [{ id: `DEC-${randomUUID()}`, category: "design-intent", title: rule, reason: rule, requirement: rule, condition: null, consequence: "Nobody confirmed this rule. It was read from the code.", status: "observed", discoveryOrigin: "ai-discovered",
            considerationId: "discovery:read-" + createHash("sha256").update(JSON.stringify(checks)).digest("hex").slice(0, 12), evidence: evidence.map(id => `Evidence: ${fileNamed.get(fileOf(id))}: ${rowOf(id, project)}`),
            source: { file, symbol: method.symbol, fingerprint: methodFingerprint(method), patternId: DISCOVERY_PATTERN }, check: { checks, evidence: evidenceOf(evidence, project, fileNamed), held: true, files: [...new Set(evidence.map(id => fileNamed.get(fileOf(id))!))] } }] : [];
    });
    return { facts, questions: questions.flatMap(question => asGenerated(question, of(question.line) ?? methods.find(method => usesField(question.line, method, project)) ?? methods[0]!, source, index, project, fileNamed)).filter(question => !isQuestionReviewed(question, output, root)) };
}

/** The facts of the method a line stands in. Methods of the same name are told apart by their order. */
function methodAt(line: string, project: Project, source: SourceFacts): MethodFacts | undefined {
    const start = methodOf(line, project), name = methodName(line, project);
    if (!start || !name) return undefined;
    const twins = (project.methods.get(name) ?? []).filter(id => fileOf(id) === fileOf(line)), found = source.methods.filter(method => method.methodName === name && method.hasBody !== false).sort((a, b) => a.lineNumber - b.lineNumber);
    return found[twins.indexOf(start)] ?? found[0];
}
function usesField(line: string, method: MethodFacts, project: Project): boolean {
    const field = /(\w+)\s*(?:=|;)/.exec(rowOf(line, project))?.[1], start = project.methods.get(method.methodName)?.find(id => fileOf(id) === fileOf(line));
    return !!field && !!start && blockOf(start, project).some(id => new RegExp(`\\b${field}\\b`).test(rowOf(id, project)));
}

function asGenerated(item: OpenQuestion, method: MethodFacts, source: SourceFacts, index: DependencyIndex, project: Project, fileNamed: Map<string, string>): GeneratedQuestion {
    const main = fileOf(item.line), seen = [...new Set([...item.places, ...item.answers.flatMap(answer => answer.evidence)])], cited = seen.map((id, i) => ({ id: `M1.L${i + 1}`, text: `${id}: ${rowOf(id, project)}` }));
    // Methods of other files that the answers rest on. A later change there brings the decision up as well.
    const linked = new Map<string, { entry: MethodEntry; cited: string[] }>();
    for (const id of seen.filter(id => fileOf(id) !== main)) {
        const file = fileNamed.get(fileOf(id)), other = file ? index.source(file) : undefined, found = other && methodAt(id, project, other), entry = found && index.method(file!, found.symbol);
        if (entry) linked.set(entry.file + entry.method.symbol, { entry, cited: [...linked.get(entry.file + entry.method.symbol)?.cited ?? [], rowOf(id, project)] });
    }
    const option = (answer: OpenAnswer): RawAnswer => ({ label: answer.label, reason: answer.rule, requirement: answer.rule, currentCodeImpact: TODAY[answer.today]!, proposedCondition: null,
        consequence: item.kind === "reason" ? `This may happen: ${/Reason: (.*)$/s.exec(answer.rule)?.[1] ?? answer.label}` : `The code no longer does what was decided: ${answer.label}.`,
        check: { checks: answer.checks, evidence: evidenceOf(answer.evidence, project, fileNamed), held: answer.today === "holds", files: [...new Set(answer.evidence.map(id => fileNamed.get(fileOf(id))!))], looksFor: answer.looksFor, today: answer.today, why: answer.why } });
    return { discoveryOrigin: "ai-discovered",
        detection: { patternId: DISCOVERY_PATTERN, category: "design-intent", filePath: source.filePath, className: method.className, fieldName: method.methodName, symbol: method.symbol, lineNumber: method.lineNumber,
            evidence: { methodFingerprint: methodFingerprint(method), citations: cited.map(fact => fact.text), citationIds: cited.map(fact => fact.id), citedFacts: cited, dataKeys: [], impact: "high", confidence: "high", kind: item.kind,
                change: { id: source.contentFingerprint ?? "", topic: item.question, topics: [item.question], places: item.places.filter(id => fileOf(id) === main).map(id => rowOf(id, project)) },
                process: { concern: item.found, code: rowOf(item.line, project), fits: Object.fromEntries(item.answers.map(answer => [answer.label, answer.today === "holds"])), investigation: [], behavior: [] },
                ...(item.ownWords ? { writtenBy: "devrecall" } : {}),
                ...(linked.size ? { investigated: [...linked.values()].map(({ entry, cited }) => ({ kind: "method", relationship: "method", file: entry.file, symbol: entry.method.symbol, methodFingerprint: methodFingerprint(entry.method), facts: semanticFacts(entry.method), cited })) } : {}) } },
        question: { category: "design-intent", considerationId: "discovery:" + item.key, question: item.question, explanation: item.found, options: item.answers.map(option) } };
}

export interface CheckOutcome {
    /** Broken for certain, read from the code. Shown without asking the model. */
    broken: Map<string, SemanticReviewResult>;
    /** Decisions whose check gave a clear answer. Warnings about them that are not in the plan are over. */
    settled: Set<string>;
    /** Notes about something nobody confirmed, or that the code alone does not show. */
    notes: string[];
    /** Applied to the saved decisions. Undefined when nothing changed. */
    update?: (decisions: Decision[]) => Decision[];
}

/** The code a check is about, whatever it asks of it. */
const targetOf = (check: CodeCheck) => JSON.stringify(check.kind === "value" ? [check.file, check.code] : check.kind === "condition" ? [check.file, check.name ?? check.statement] : check.kind === "after" ? check.event : check.places);
const hash = (value: unknown) => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Looks up every saved check the changed file has to do with. What holds is not reviewed by the model, what is broken is reported from the code,
 * and only what the code does not show stays in the plan. `previous`: the file as it was before this save, if known.
 */
export async function reviewChecks(plan: SemanticReviewPlan, decisions: Decision[], index: DependencyIndex, root: string, file: string, provider: AIProvider | undefined, previous?: SourceFacts): Promise<CheckOutcome> {
    const saved = index.relative(file), broken = new Map<string, SemanticReviewResult>(), notes: string[] = [], settled = new Set<string>(), edits = new Map<string, Partial<Decision>>(), watched = decisions.filter(d => d.check?.checks.length && (d.status === "accepted" || d.status === "observed"));
    if (!saved || !watched.length) return { broken, settled, notes };
    const { project, nameOf, fileNamed } = projectFrom(index), name = nameOf.get(saved);
    for (const decision of watched) {
        let check: SavedCheck = decision.check!, now: Judgement = judge(check.checks, project, check.held);
        const named = check.checks.flatMap(item => item.kind === "same" ? item.places.map(place => place.file) : item.kind === "after" ? item.event.file ?? [] : item.file), at = now.at.map(id => fileNamed.get(fileOf(id))!);
        // A limit of the condition may be set in the saved file.
        const limit = check.checks.some(item => item.kind === "condition" && (project.order.get(item.file) ?? []).some(id => new RegExp(`\\b${name}\\.[A-Z]`).test(rowOf(id, project))));
        if (!limit && decision.source.file !== saved && !named.includes(name!) && ![...check.files, ...check.evidence.map(item => item.file), ...at].includes(saved)) continue;
        // Something new takes care of the moment. Whether that is what was wanted, a small question decides once.
        const wanted = check.checks.length === 1 ? check.checks[0]! : undefined;
        if (now.result === "unclear" && wanted?.kind === "after" && wanted.wanted && !wanted.action && provider) {
            try { check = { ...check, checks: [await wantedDone(provider, wanted, project)] }; now = judge(check.checks, project, check.held); } catch (error) { console.warn("DevRecall: Could not look at what is new for", decision.id, String(error)); }
        }
        if (now.result === "holds") { const files = [...new Set([...check.checks[0]!.kind === "after" ? now.at.map(id => fileNamed.get(fileOf(id))!) : check.files, ...now.at.map(id => fileNamed.get(fileOf(id))!)])]; if (!check.held || files.some(item => !check.files.includes(item))) check = { ...check, held: true, files: files.length ? files : check.files }; }
        if (check !== decision.check) edits.set(decision.id, { check });
        const rule = (decision.requirement ?? decision.reason).replace(/\s*Reason: .*$/s, "").replace(/\.$/, "");
        if (decision.status === "observed") {
            // A warning about a decision on the same code says it already.
            const about = (d: Decision) => new Set((d.check?.checks ?? []).map(targetOf));
            if (now.result === "broken" && watched.some(other => other.status === "accepted" && [...about(other)].some(target => about(decision).has(target)) && judge(other.check!.checks, project, other.check!.held).result === "broken")) continue;
            // Nobody confirmed it. The next reading of the file records what applies now.
            if (now.result === "broken" || now.result === "unclear") edits.set(decision.id, { status: "superseded", evidence: [...decision.evidence ?? [], `Evidence: No longer in the code: ${now.why}`] });
            if (now.result === "broken") notes.push(`A rule that DevRecall read from the code, and nobody confirmed, has changed: "${rule}". Now ${now.why.replace(/, but may not be .*$/, "")}.`);
            continue;
        }
        const own = plan.jobs.filter(job => job.decision.id === decision.id), rest = plan.jobs.filter(job => job.decision.id !== decision.id), seen = [now.result, now.why, now.at.map(id => rowOf(id, project)), check.checks];
        plan.unavailable = plan.unavailable.filter(item => item.decision.id !== decision.id || now.result === "unclear");
        if (now.result !== "unclear") settled.add(decision.id);
        const job = own[0] ?? standIn(decision, index, root, saved, now, project, nameOf, previous), snapshotKey = hash([semanticDecisionKey(decision), seen, own.map(item => item.snapshotKey)]);
        if (now.result === "holds" || now.result === "not built yet") { plan.jobs = rest; plan.unchanged = [...plan.unchanged.filter(item => item.key !== job.key), ...(own.length ? own : [job]).map(item => ({ key: item.key, snapshotKey }))]; continue; }
        plan.unchanged = plan.unchanged.filter(item => item.key !== job.key);
        if (now.result === "unclear") {
            if (own.length) { own.forEach(item => { item.snapshotKey = hash([item.snapshotKey, seen]); }); continue; }
            notes.push(`This save touches your decision "${rule}", and the code alone does not show whether it still holds: ${now.why}.`);
            continue;
        }
        plan.jobs = [...rest, Object.assign(job, { snapshotKey })];
        broken.set(job.key, { decisionId: decision.id, category: decision.category, status: "POTENTIAL_CONFLICT", readFromCode: true, headline: `changed: ${now.why}`, consequence: decision.consequence, baselineKind: "recorded-method-facts",
            explanation: `DevRecall looked for this in the code: ${now.why}.`, evidence: [...now.at.map((id, i) => ({ id: `C${i + 1}`, kind: "current" as const, text: `${fileNamed.get(fileOf(id))}: ${rowOf(id, project)}` })), ...check.evidence.map((item, i) => ({ id: `R${i + 1}`, kind: "original-citation" as const, text: `${item.file}: ${item.code}` }))] });
    }
    return { broken, settled, notes, ...(edits.size ? { update: stored => stored.map(d => edits.has(d.id) ? { ...d, ...edits.get(d.id) } : d) } : {}) };
}

/** A review of a decision whose own method may be the same as before, because the change is somewhere else. */
function standIn(decision: Decision, index: DependencyIndex, root: string, saved: string, now: Judgement, project: Project, nameOf: Map<string, string>, previous: SourceFacts | undefined): SemanticReviewJob {
    const job: SemanticReviewJob = { decision, key: hash([path.resolve(root), decision.id, "check"]), snapshotKey: "", baselineKind: "recorded-method-facts", evidence: [], hasVisibleChange: true, contextFiles: [...new Set([saved, decision.source.file])] };
    if (decision.source.file === saved) return job;
    const source = index.source(saved), old = new Map(previous?.methods.map(method => [method.symbol, discoveryFingerprint(method)])), line = now.at.find(id => fileOf(id) === nameOf.get(saved));
    const method = line && source ? methodAt(line, project, source) : source?.methods.find(item => item.hasBody && old.has(item.symbol) && old.get(item.symbol) !== discoveryFingerprint(item)) ?? source?.methods.find(item => item.hasBody);
    return method ? { ...job, relatedContext: { changedFile: saved, changedSymbol: method.symbol, anchorFile: decision.source.file, relationship: "Saved check" } } : job;
}
