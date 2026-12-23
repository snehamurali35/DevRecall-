import path from "node:path";
import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { Condition } from "../models/Decision.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
import { conditionProblem } from "../memory/MonitoringCondition.js";
import { businessFacts, dataKeyFromFact } from "../semantic/BusinessFacts.js";
import { controlContextFacts } from "../semantic/ControlContext.js";
import { DISCOVERY_PATTERN, isQuestionReviewed, methodFingerprint, summarizeDiscoveryFeedback } from "./DiscoveryEvidence.js";
import type { InvestigatedSource } from "./Provenance.js";
import type { MethodCase } from "./MethodCases.js";
import { affected, sameDecision, untrue } from "./AnswerCheck.js";
import { caseImpact, changeQuestion, earlierQuestion, specificPrompt, specificSchema, unspecific } from "./SpecificQuestions.js";

type Obj = Record<string, unknown>;
type Fact = { id: string; text: string; origin?: {
    file: string; symbol: string; relationship: string;
    via?: {file: string; symbol: string};
    referenceName?: string; referenceMatch?: string; dataKey?: string;
} };
export type Anchor = { id: string; method: MethodFacts; facts: Fact[] };
export const DISCOVERY_BATCH_SIZE = 3;
export const MAX_BATCH_QUESTIONS = 5;
const MAX_FACTS = 28;
const MAX_TEXT = 500;
const PROMPT_WARN_CHARS = 20000;

function object(value: unknown): Obj | undefined {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Obj : undefined;
}

function string(value: unknown, max = MAX_TEXT): string | undefined {
    if (typeof value !== "string") return undefined;
    const clean = value.trim();
    return clean.length > 0 && clean.length <= max ? clean : undefined;
}

function slug(value: unknown): string | undefined {
    const text = string(value, 64)?.toLowerCase().replace(/[ _]+/g, "-");
    return text && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text) ? text : undefined;
}

const textSchema = { type: "string" };
const optionSchema = {
    type: "object", additionalProperties: false,
    required: ["label","reason","consequence","currentCodeImpact","proposedCondition"],
    properties: {
        label: textSchema, reason: textSchema, consequence: textSchema, currentCodeImpact: textSchema,
        proposedCondition: {
            anyOf: [
                { type: "null" },
                { type: "object", additionalProperties: false,
                    required: ["check","operator","expected","target"],
                    properties: {
                        check: textSchema, operator: textSchema,
                        expected: { anyOf: [{ type:"integer" }, { type:"boolean" }] },
                        target: { anyOf: [{ type:"null" }, { type:"object", additionalProperties:false,
                            required:["annotation"], properties:{ annotation:textSchema } }] }
                    }
                }
            ]
        }
    }
};
export const DISCOVERY_SCHEMA = {
    type: "object", additionalProperties: false, required: ["questions"],
    properties: {
        questions: { type:"array", maxItems: MAX_BATCH_QUESTIONS, items: {
            type:"object", additionalProperties:false,
            required:["anchor","evidenceIds","category","concernKey","impact","confidence","question","explanation","options"],
            properties: {
                anchor: textSchema, evidenceIds:{type:"array", minItems:1, maxItems:4, items:textSchema},
                category:textSchema, concernKey:textSchema,
                impact:{enum:["high","medium","low"]}, confidence:{enum:["high","medium","low"]},
                question:textSchema, explanation:textSchema,
                options:{type:"array", minItems:2, maxItems:3, items:optionSchema}
            }
        }}
    }
};

export function buildAnchors(methods: MethodFacts[]): Anchor[] {
    // Each method is eligible; no catalog pattern is required. Budget bounds local model latency.
    const counts = new Map<string, number>();
    for (const method of methods) counts.set(method.symbol, (counts.get(method.symbol) ?? 0) + 1);
    return methods.filter(m => m.hasBody === true && counts.get(m.symbol) === 1)
        .map((method, i) => {
            const id = "M" + (i + 1);
            const context = controlContextFacts(method.semanticShape, method.semanticShapeComplete, method.calls);
            // Preserve call evidence and reserve room for relationships in
            // the existing discovery budget; no additional model calls.
            const business = businessFacts(method);
            const values = [
                ...[...new Set(method.calls)].slice(0, 8).map(value => "Call: " + value),
                ...business.filter(f=>f.startsWith("Data access:")).slice(0,8),
                ...business.filter(f=>f.startsWith("Business:")).slice(0,10),
                ...context.slice(0,4),
                ...(context.length > 4 ? ["Additional call context omitted from discovery input."] : []),
                ...method.annotations.slice(0, 5).map(value => "Explicit annotation: " + value),
                ...method.unresolvedAnnotations.slice(0, 3).map(value => "Unresolved annotation: " + value),
                ...(method.statementKinds ?? []).slice(0, 10).map(value => "Statement kind: " + value),
                ...(method.modifiers ?? []).map(value => "Modifier: " + value),
                "Return type: " + (method.returnType ?? "unknown")
            ];
            const facts = [...new Set(values)].slice(0, MAX_FACTS)
                .map((text, index) => ({id: id + "." + (index + 1), text: text.slice(0, 260)}));
            return { id, method, facts };
        });
}

function option(value: unknown, checks: SupportedCheck[], specific = false, example?: MethodCase): RawAnswer | undefined {
    const given = object(value);
    if (!given) return undefined;
    const requirement = specific ? string(given.requirement, 400) : undefined, expected = specific && example ? string(given.expected, 200) : undefined;
    if (specific && !requirement) return undefined;
    // What the current code does in the case is known, so it is stated instead of estimated by the model.
    const raw: Obj = specific ? { ...given, reason: requirement, currentCodeImpact: caseImpact(example, expected) } : given;
    const label = string(raw.label), reason = string(raw.reason), consequence = string(raw.consequence),
        currentCodeImpact = string(raw.currentCodeImpact);
 
    if (!label || !reason || !consequence || !currentCodeImpact) return undefined;
    if (currentCodeImpact.toLowerCase() === "null") {
        return undefined;
    }
    let proposedCondition: Condition | null = null;
    const p = object(raw.proposedCondition);
    if (p && typeof p.check === "string" && typeof p.operator === "string" &&
        (typeof p.expected === "boolean" || typeof p.expected === "number")) {
        const target = object(p.target);
        const candidate: Condition = {
            check: p.check, operator: p.operator, expected: p.expected,
            target: typeof target?.annotation === "string" ? { annotation: target.annotation } : null
        };
        if (!conditionProblem(candidate, checks)) proposedCondition = candidate;
    }
    return { label, reason, consequence, currentCodeImpact, proposedCondition, ...(requirement ? { requirement } : {}), ...(expected ? { expected } : {}), ...(given.keepsEarlier === true ? { keepsEarlier: true } : {}) };
}

/** Method anchors that have no accepted, dismissed or unresolved decision for their current snapshot. */
export function undecidedAnchors(output: AnalyzerOutput, _root: string): Anchor[] {
    const source = output.analysis.sourceFacts;
    if (!source) return [];
    // An existing decision answers a concern, not every possible question about its method.
    return buildAnchors(source.methods);
}

export interface ProbedMethod {
    /** Computed behavior on concrete inputs, citable as M1.C1, M1.C2, ... */
    cases: MethodCase[];
    /** Constants the method uses, with their values, citable as M1.K1, ... */
    constants: string[];
    /** What changed since the method was last asked about, citable as M1.D1, ... */
    changes: string[];
    /** What the developer decided about this method before, citable as M1.E1, ... `conflict` when verification saw the change break it. */
    earlier: { id: string; text: string; conflict: boolean }[];
    /** More runs, to test the rules of the answers on. */
    trials?: MethodCase[];
    /** Something this and another method did together before the change and no longer do. */
    broken?: { then: string; says: string; inputs: string; before: string; after: string }[];
    /** An input for which the change gave another result. It is also the first case. */
    change?: { inputs: string; before: string; after: string };
}

export interface DiscoveryAugment {
    facts?: Record<string, string[]>;
    /** Provenance aligned index-for-index with `facts`; undefined for a finding about no other method. */
    sources?: Record<string, (InvestigatedSource | undefined)[]>;
    /** Set when the method was probed: questions must then be about concrete cases, values and names. */
    probed?: Record<string, ProbedMethod>;
}

/** Group the sources of the retrieved facts a question actually cited; uncited retrievals are not provenance. */
function citedProvenance(anchor: Anchor, ids: string[], augment?: DiscoveryAugment): InvestigatedSource[] {
    const grouped = new Map<string, InvestigatedSource>();
    for (const id of ids) {
        const match = new RegExp("^" + anchor.id + "\\.T(\\d+)$").exec(id);
        const source = match ? augment?.sources?.[anchor.id]?.[Number(match[1]) - 1] : undefined;
        const text = match ? anchor.facts.find(f => f.id === id)?.text : undefined;
        if (!source || !text) continue;
        const key = JSON.stringify([source.kind, source.relationship, source.file, source.symbol, source.decisionId ?? null, source.referenceName ?? source.dataKey ?? null]);
        const entry = grouped.get(key) ?? {...source, cited: []};
        if (!entry.cited.includes(text)) entry.cited.push(text);
        grouped.set(key, entry);
    }
    // Close the path: a method reached through an intermediate is only as trustworthy as that link,
    // so the intermediate is recorded too, even when the question did not cite it.
    const all = (augment?.sources?.[anchor.id] ?? []).filter(source => source !== undefined);
    for (let round = 0; round < 8; round++) {
        let grew = false;
        for (const source of [...grouped.values()]) {
            if (!source.via) continue;
            const present = [...grouped.values()].some(g => g.kind === "method" && g.symbol === source.via!.symbol && g.file === source.via!.file);
            const link = present ? undefined : all.find(a => a.kind === "method" && a.symbol === source.via!.symbol && a.file === source.via!.file);
            if (link) {
                grouped.set(JSON.stringify([link.kind, link.relationship, link.file, link.symbol, null, link.referenceName ?? link.dataKey ?? null]), {...link, cited: []});
                grew = true;
            }
        }
        if (!grew) break;
    }
    return [...grouped.values()];
}

/** Explicitly named investigated methods require a citation from that method.
 * This detects a narrow, checkable citation mismatch, not semantic entailment. */
function referencesAreCited(anchor: Anchor, evidenceIds: string[], text: string, augment?: DiscoveryAugment): boolean {
    const sources = augment?.sources?.[anchor.id] ?? [];
    const cited = new Set(evidenceIds);
    const hasCitation = (source: InvestigatedSource) => sources.some((other,i) =>
        other?.file === source.file && other.symbol === source.symbol && cited.has(anchor.id + ".T" + (i+1)));
    for (const source of sources) {
        if (source?.kind !== "method") continue;
        const [owner, signature] = source.symbol.split("#");
        if (!signature) continue;
        const short = owner.split(".").pop() + "#" + signature.split("(")[0];
        const escaped = short.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
        if (new RegExp("(^|[^\\w$])" + escaped + "(?=$|[^\\w$])").test(text) && !hasCitation(source)) {
            // If the same short name maps to several observed methods, a citation to
            // any of them is sufficient for this narrow check; no dispatch inference.
            if (!sources.some(other => other?.kind === "method" &&
                other.symbol.split("#")[0].split(".").pop() + "#" + other.symbol.split("#")[1]?.split("(")[0] === short &&
                hasCitation(other))) return false;
        }
    }
    return true;
}

export class DiscoveryService {
    constructor(private readonly provider: AIProvider) {}

    async generate(output: AnalyzerOutput, root: string, registeredChecks: SupportedCheck[],
                   catalogQuestions: GeneratedQuestion[], limit: number,
                   augment?: DiscoveryAugment, anchorIds?: string[]): Promise<GeneratedQuestion[]> {
        if (limit <= 0) return [];
        const eligible=undecidedAnchors(output,root).filter(a=>!anchorIds || anchorIds.includes(a.id));
        const results: GeneratedQuestion[]=[];
        for (let i=0;i<eligible.length && results.length<limit;i+=DISCOVERY_BATCH_SIZE) {
            const batch=eligible.slice(i,i+DISCOVERY_BATCH_SIZE).map(a=>a.id);
            try {
                results.push(...await this.generateBatch(output,root,registeredChecks,catalogQuestions,
                    Math.min(limit-results.length,MAX_BATCH_QUESTIONS),augment,batch));
            } catch (error) {
                if (eligible.length<=DISCOVERY_BATCH_SIZE) throw error;
                console.warn("DevRecall: discovery batch failed; remaining methods will still be reviewed",batch,String(error));
            }
        }
        return results;
    }

    private async generateBatch(output: AnalyzerOutput, root: string, registeredChecks: SupportedCheck[],
                   catalogQuestions: GeneratedQuestion[], limit: number, augment: DiscoveryAugment | undefined,
                   anchorIds: string[]): Promise<GeneratedQuestion[]> {
        const source = output.analysis.sourceFacts;
        if (!source || limit <= 0) return [];
        const relative = path.relative(root, source.filePath);
        if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return [];

        // Only method-targeted registered checks are compatible with a synthetic
        // discovery anchor. Existing replica checker depends on a real catalog detection.
        const checks = registeredChecks.filter(check => check.targetKind === "method");
        const anchors = undecidedAnchors(output, root).filter(a=>anchorIds.includes(a.id));
        // Facts gathered by an optional investigation step. They are cited exactly like
        // the anchor's own facts and pass through the same validation below.
        for (const anchor of anchors) {
            (augment?.facts?.[anchor.id] ?? []).forEach((text, i) => {
                const source = augment?.sources?.[anchor.id]?.[i];
                anchor.facts.push({id: anchor.id + ".T" + (i + 1), text: text.slice(0, 260),
                    ...(source ? {origin:{file:source.file,symbol:source.symbol,relationship:source.relationship,
                        via:source.via,referenceName:source.referenceName,referenceMatch:source.referenceMatch,dataKey:source.dataKey}} : {})});
            });
        }
        if (!anchors.length) return [];
        const probed = anchors.length === 1 ? augment?.probed?.[anchors[0].id] : undefined;
        if (probed) {
            const [{ id, facts }] = anchors;
            facts.push(...probed.earlier.map((item, i) => ({ id: `${id}.E${i + 1}`, text: "Earlier decision: " + item.text.slice(0, 400) })),
                ...probed.constants.map((text, i) => ({ id: `${id}.K${i + 1}`, text })),
                ...probed.changes.map((text, i) => ({ id: `${id}.D${i + 1}`, text: "Changed: " + text.slice(0, 400) })),
                ...probed.cases.map((item, i) => ({ id: `${id}.C${i + 1}`, text: `Case: with ${item.inputs}: ${item.result} (${item.note})${affected(item) ? `; earlier version: ${item.before}` : affected(item) === false ? "; the same before the change" : ""}` })));
        }

        const symbols = new Set(anchors.map(a => a.method.symbol));
        const prior = output.memory.decisions.filter(d =>
            symbols.has(d.source.symbol) &&
            path.resolve(root, d.source.file) === path.resolve(source.filePath))
            .slice(-20).map(d => ({
                symbol:d.source.symbol, concernKey:d.considerationId, status:d.status,
                title:d.title.slice(0, 160), reason:d.reason.slice(0, 160)
            }));
        const input = {
            methods: anchors.map(a => ({
                anchor:a.id, symbol:a.method.symbol, facts:a.facts,
                // Facts are limited and may omit branches/operations.
                note:"Bounded lexical observations, not resolved call targets or complete execution order; omitted facts and hidden values are unknown."
            })),
            knownConcerns: [
                ...output.analysis.detections.filter(d => symbols.has(d.symbol))
                    .map(d => ({symbol:d.symbol, category:d.category, pattern:d.patternId})),
                ...catalogQuestions.filter(q => symbols.has(q.detection.symbol))
                    .map(q => ({symbol:q.detection.symbol, question:q.question.question}))
            ],
            ...(anchors.some(a => (augment?.facts?.[a.id] ?? []).length) ? {relatedFactsNote:
                "Facts with a .T id were gathered from linked methods or remembered decisions by a read-only " +
                "investigation. Use origin to identify the method and relationship. Reference matches are exact " +
                "call-name candidates, not proof of dispatch or shared state. Other related facts are lexical. " +
                "Cite the .T IDs for any investigated implementation used to justify a question. " +
                "'Remembered requirement' facts are earlier developer decisions, not code behavior."} : {}),
            priorDeveloperFeedback: prior,
            projectFeedbackSummary: summarizeDiscoveryFeedback(output),
            supportedChecks: checks.map(c => ({
                checkId:c.checkId, description:c.description, operators:c.operators,
                valueType:c.valueType, allowedAnnotations:c.allowedAnnotations
            }))
        };
        console.log(
            "DevRecall final discovery input:",
            JSON.stringify(input, null, 2)
        );
        const prompt = `You are DevRecall's engineering intent discovery assistant.
Identify application-specific business rules and implementation assumptions implied by the supplied facts
that later code changes could contradict. Look across all relevant categories: workflows, ownership,
eligibility, authorization, state transitions, calculations, validation, data integrity, reliability,
concurrency, resource limits, contracts, ordering, and new concerns supported by evidence.

For each distinct concern ask what intended behavior must remain true. Explain a concrete possible
failure, and offer two or three meaningful alternatives. Prefer substantial consequences over generic
best practices. Reject invented requirements, database contracts, roles, and unsupported runtime claims.
A candidate shared property does not prove aliasing or a shared database field. Accessor names suggest
reads/writes, not guaranteed effects. Missing context is not missing behavior. REDACTED_LITERAL is a
hidden value; never guess it. Cite the exact IDs of every supplied implementation fact you rely on,
including related .T facts when relevant. Remembered requirements are intent, not code evidence.
Use only registered checks; otherwise proposedCondition is null. Do not ask an already reviewed concern.

Return only valid JSON with a questions array, at most ${limit} distinct high-confidence questions.
Several questions may concern one method; use distinct kebab-case concernKey and broad category.
Each has anchor, evidenceIds (1–4 from that anchor), category, concernKey, impact, confidence,
question, explanation, and options (label, reason, consequence, currentCodeImpact, proposedCondition).
If evidence does not support a meaningful concern, return {"questions":[]}.
EXAMPLE — illustrate the reasoning and response format only.
Do not reuse these example identifiers or facts.

Observed evidence:
- E1: jobRepository.markCompleted
- E2: notificationService.sendCompletion

Example response:

{
  "questions": [
    {
      "anchor": "EXAMPLE_METHOD",
      "evidenceIds": ["E1", "E2"],
      "category": "failure-recovery",
      "concernKey": "independent-completion-notification",
      "impact": "high",
      "confidence": "high",
      "question": "If notification delivery fails, should the job remain completed or should completion depend on successful notification delivery?",
      "explanation": "The method contains separate completion and notification calls. If these operations can fail independently, the application needs a defined recovery policy.",
      "options": [
        {
          "label": "Job remains completed if notification fails",
          "reason": "Job completion and notification delivery are independent business outcomes.",
          "consequence": "Notification delivery may need separate recovery without reprocessing the completed job.",
          "currentCodeImpact": "Separate method calls are visible, but the supplied evidence does not establish whether notification failures affect job completion.",
          "proposedCondition": null
        },
        {
          "label": "Completion requires successful notification delivery",
          "reason": "The workflow is considered complete only when both outcomes succeed.",
          "consequence": "A notification failure requires recovery that preserves the workflow's completion requirements.",
          "currentCodeImpact": "The observed calls do not establish a guarantee that completion and notification delivery succeed together.",
          "proposedCondition": null
        }
      ]
    }
  ]
}

Apply the same reasoning approach to the actual input.
Do not copy the example concern unless independently supported
by the actual evidence.
INPUT:
${JSON.stringify(input)}`;
        // Local models silently truncate prompts that exceed their context window.
        if (prompt.length > PROMPT_WARN_CHARS) {
            console.warn("DevRecall: discovery prompt is " + prompt.length +
                " characters; a local model with a small context window may truncate it.");
        }

        if (!probed) return this.accept(await this.provider.generate(prompt, DISCOVERY_SCHEMA), anchors, output, root, checks, catalogQuestions, limit, augment, () => {});
        // A small model corrects a vague question when told what is missing; it seldom avoids one unprompted.
        const problems: string[] = [], refused: unknown[] = [];
        const request = async (corrections: string[]) => this.accept(await this.provider.generate(specificPrompt(input, probed, limit, corrections),
            specificSchema(anchors[0].id, anchors[0].facts.map(fact => fact.id), probed, checks.length > 0, limit)), anchors, output, root, checks, catalogQuestions, limit, augment, (problem, value) => { problems.push(problem); if (value) refused.push(value); });
        const first = await request([]);
        let found = first;
        if (!first.length && problems.length) {
            found = await request([...problems]);
            // After a change some question is better than none, unless DevRecall can write a precise one itself.
            if (!found.length && probed.changes.length && !probed.change && refused.length) {
                found = this.accept({ questions: refused.slice(-1) }, anchors, output, root, checks, catalogQuestions, limit, augment, () => {}, true);
            }
        }
        // A decision the change seems to break is always brought up, whatever else the model asks.
        const broken = probed.earlier.flatMap((item, i) => !item.conflict || found.some(q => (q.detection.evidence.earlier as { id?: string } | undefined)?.id === item.id) ? [] :
            this.accept(earlierQuestion(anchors[0].id, anchors[0].method, probed, i,
                anchors[0].facts.filter(fact => fact.origin && probed.broken?.some(b => fact.origin!.symbol.startsWith(b.then + "("))).map(fact => fact.id).slice(0, 1)), anchors, output, root, checks, catalogQuestions, limit, augment, () => {}, true));
        if (broken.length) return [...broken, ...found];
        const changedInputs = new Set(probed.cases.filter(item => affected(item)).map(item => item.inputs));
        if (!probed.change || found.some(q => changedInputs.has(String((q.detection.evidence.example as { inputs?: string } | undefined)?.inputs)))) return found;
        console.log("DevRecall: the model had no usable question about the change to " + anchors[0].method.symbol + "; asking about the computed difference.");
        return [...this.accept(changeQuestion(anchors[0].id, anchors[0].method, probed.change, probed), anchors, output, root, checks, catalogQuestions, limit, augment, () => {}, true), ...found].slice(0, limit);
    }

    private accept(reply: unknown, anchors: Anchor[], output: AnalyzerOutput, root: string, checks: SupportedCheck[],
                      catalogQuestions: GeneratedQuestion[], limit: number, augment: DiscoveryAugment | undefined, onProblem: (problem: string, vague?: unknown) => void, builtIn = false): GeneratedQuestion[] {
        const source = output.analysis.sourceFacts!;
        const raw = object(reply);
        console.log(
            "Raw discovery response:",
            JSON.stringify(raw, null, 2)
        );
        if (!Array.isArray(raw?.questions)) throw new Error("Invalid discovery response: questions array required.");
        const candidates: { result: GeneratedQuestion; score: number }[] = [];
        const reject = (why: string, anchorId?: string, question?: unknown, vague?: unknown) => {
            console.log("DevRecall: discovery question rejected" + (anchorId ? " (" + anchorId + ")" : "") + ": " + why);
            onProblem((typeof question === "string" ? `"${question.slice(0, 160)}": ` : "") + why, vague);
        };
        for (const value of raw.questions.slice(0, MAX_BATCH_QUESTIONS)) {
            const q = object(value);
            if (!q) { reject("question is not an object"); continue; }
            const anchor = anchors.find(a => a.id === q.anchor);
            const tag = String(q.anchor);
            // "Eligibility / pricing" is a usable category; only its spelling is not.
            const tidy = (value: unknown) => slug(augment?.probed?.[tag] && typeof value === "string" ? value.replace(/([a-z])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") : value);
            let key = tidy(q.concernKey); const category = tidy(q.category);
            const question = string(q.question), explanation = string(q.explanation);
            if (!anchor) { reject("unknown anchor " + tag); continue; }
            // After a change the same concern may be decided anew, so it needs a name of its own.
            if (key && anchor && augment?.probed?.[anchor.id]?.changes.length && output.memory.decisions.some(d => d.status === "accepted" && d.source.symbol === anchor.method.symbol && d.considerationId === "discovery:" + key)) {
                key = key.slice(0, 55).replace(/-+$/, "") + "-" + methodFingerprint(anchor.method).slice(7, 13);
            }
            if (!key || !category) { reject("invalid concernKey or category", tag); continue; }
            if (!question || !explanation) { reject("missing question or explanation", tag); continue; }
            if (q.confidence !== "high") { reject("confidence is " + String(q.confidence) + ", not high", tag); continue; }
            if (!["high","medium"].includes(String(q.impact))) { reject("impact is " + String(q.impact), tag); continue; }
            const probed = augment?.probed?.[anchor.id];
            const example = probed?.cases[Number(new RegExp("^" + anchor.id + "\\.C(\\d+)$").exec(String(q.case))?.[1]) - 1];
            const earlier = probed?.earlier[Number(new RegExp("^" + anchor.id + "\\.E(\\d+)$").exec(String(q.earlier))?.[1]) - 1];
            // The case a question is about is evidence for it, whether or not the model listed it.
            if (example && Array.isArray(q.evidenceIds) && !q.evidenceIds.includes(q.case)) q.evidenceIds = [q.case, ...q.evidenceIds].slice(0, 4);
            if (!Array.isArray(q.evidenceIds) || q.evidenceIds.length < 1 || q.evidenceIds.length > 4) {
                reject("evidenceIds must hold 1 to 4 ids", tag); continue;
            }
            const evidence = q.evidenceIds.map(id => anchor.facts.find(fact => fact.id === id));
            if (evidence.some(fact => !fact)) { reject("cited an id that does not exist for this anchor", tag); continue; } // Fabricated or cross-method citations.
            const distinctEvidence = [...new Set(evidence.map(fact => fact!.text))];
            // A return type or modifier alone isn't sufficient evidence for a behavioral risk, and a
            // same-name reference candidate (no matching declared type) cannot carry a question by itself.
            const behavioral = evidence.filter(fact => fact!.origin?.referenceMatch !== "same-name-candidate")
                .map(fact => fact!.text);
            if (!behavioral.some(fact => /^(Call:|Case:|Changed:|Generated analysis|Explicit annotation:|Statement kind:|Data access:|Business:|Related (?:callee|caller|method|reference|data) \S+: (?:Data access:|Business:|Call context:|Lexical call \d+:|Explicit annotation:))/.test(fact))) {
                reject("no behavioral evidence (a return type, modifier or same-name candidate alone is not enough)", tag); continue;
            }
            if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 3) { reject("needs two or three options", tag); continue; }
            const options = q.options.map(value => option(value, checks, probed !== undefined, example));
            if (options.some(a => !a)) { reject("an option is malformed", tag); continue; }
            const validOptions = options as RawAnswer[];
            if (new Set(validOptions.map(a => a.label.toLowerCase())).size !== validOptions.length ||
                validOptions.some(a => /^(not sure|not relevant)$/i.test(a.label))) { reject("options are duplicated or non-committal", tag); continue; }
            const texts = anchor.facts.map(f => f.text), vague = probed && !builtIn && unspecific(question, validOptions, texts, texts, anchor.method);
            if (vague) { reject(vague, tag, question, value); continue; }
            const wrong = probed && !builtIn && untrue(question, validOptions, example, earlier !== undefined, probed, anchor.method, anchor.id);
            if (wrong) { reject(wrong, tag, question); continue; }
            if (probed && !builtIn && candidates.some(other => sameDecision({ options: other.result.question.options as RawAnswer[], example: other.result.detection.evidence.example !== undefined }, { options: validOptions, example: example !== undefined }))) {
                console.log("DevRecall: left out a question that repeats another one: " + question);
                continue;
            }
            // Deterministic guard against exact known consideration IDs and repeated question text.
            if (catalogQuestions.some(c => c.detection.symbol === anchor.method.symbol &&
                (c.question.considerationId === key || c.question.question.toLowerCase() === question.toLowerCase())) ||
                output.memory.decisions.some(d => d.source.symbol === anchor.method.symbol &&
                    path.resolve(root,d.source.file) === path.resolve(source.filePath) &&
                    d.status === "accepted" && (d.considerationId === key || d.considerationId === "discovery:"+key))) { reject("duplicates a known concern or an accepted decision", tag); continue; }
            if (!referencesAreCited(anchor, q.evidenceIds as string[],
                [question, explanation, ...validOptions.flatMap(a => [a.label,a.reason,a.consequence,a.currentCodeImpact])].join(" "),augment)) {
                reject("names an investigated method without citing its evidence", tag);
                continue;
            }
            const investigated = citedProvenance(anchor, q.evidenceIds as string[], augment);
            const citationIds = [...new Set(q.evidenceIds as string[])];
            const result: GeneratedQuestion = {
                discoveryOrigin: "ai-discovered",
                detection: { patternId:DISCOVERY_PATTERN, category, filePath:source.filePath,
                    className:anchor.method.className, fieldName:anchor.method.methodName,
                    symbol:anchor.method.symbol, lineNumber:anchor.method.lineNumber,
                    evidence: { methodFingerprint:methodFingerprint(anchor.method), citations:distinctEvidence, citationIds,
                        citedFacts: citationIds.map(id => anchor.facts.find(f => f.id === id)!),
                        dataKeys: [...new Set(evidence.map(f=>dataKeyFromFact(f!.text)).filter((k): k is string=>!!k))],
                        impact:q.impact, confidence:q.confidence,
                        ...(example ? { example: { inputs: example.inputs, result: example.result } } : {}),
                        ...(earlier ? { earlier } : {}),
                        ...(builtIn ? { writtenBy: "devrecall" } : {}),
                        ...(investigated.length ? { investigated } : {}) } },
                question: { category, considerationId:"discovery:" + key, question, explanation,
                    options:validOptions }
            };
            if (!isQuestionReviewed(result,output,root)) {
                candidates.push({result, score:q.impact === "high" ? 2 : 1});
            }
        }
        const seen = new Set<string>();
        const seenText = new Set<string>();
        return candidates.sort((a,b) => b.score-a.score).filter(({result}) => {
            const key = result.detection.symbol+"|"+result.question.considerationId;
            const textKey = result.detection.symbol+"|"+result.question.question.trim().toLowerCase();
            if (seen.has(key) || seenText.has(textKey)) return false;
            seen.add(key); seenText.add(textKey);
            return true;
        }).slice(0, limit).map(({result}) => result);
    }
}
