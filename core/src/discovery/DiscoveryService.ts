import path from "node:path";
import type { AIProvider } from "../ai/AIProvider.js";
import type { GeneratedQuestion } from "../ai/QuestionGenerator.js";
import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { AnalyzerOutput, MethodFacts } from "../models/Analysis.js";
import type { Condition } from "../models/Decision.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
import { conditionProblem } from "../memory/MonitoringCondition.js";
import { controlContextFacts } from "../semantic/ControlContext.js";
import { DISCOVERY_PATTERN, isQuestionReviewed, methodFingerprint, summarizeDiscoveryFeedback } from "./DiscoveryEvidence.js";
import type { InvestigatedSource } from "./Provenance.js";

type Obj = Record<string, unknown>;
type Fact = { id: string; text: string; origin?: {
    file: string; symbol: string; relationship: string;
    via?: {file: string; symbol: string};
    referenceName?: string; referenceMatch?: string;
} };
export type Anchor = { id: string; method: MethodFacts; facts: Fact[] };
const MAX_METHODS = 6;
const MAX_FACTS = 16;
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
        questions: { type:"array", maxItems: 3, items: {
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
        .slice(0, MAX_METHODS).map((method, i) => {
            const id = "M" + (i + 1);
            const context = controlContextFacts(method.semanticShape, method.semanticShapeComplete, method.calls);
            // Preserve call evidence and reserve room for relationships in
            // the existing discovery budget; no additional model calls.
            const values = [
                ...[...new Set(method.calls)].slice(0, 8).map(value => "Call: " + value),
                ...context.slice(0,4),
                ...(context.length > 4 ? ["Additional call context omitted from discovery input."] : []),
                ...method.annotations.slice(0, 5).map(value => "Explicit annotation: " + value),
                ...method.unresolvedAnnotations.slice(0, 3).map(value => "Unresolved annotation: " + value),
                ...(method.statementKinds ?? []).slice(0, 10).map(value => "Statement kind: " + value),
                ...(method.modifiers ?? []).map(value => "Modifier: " + value),
                "Return type: " + (method.returnType ?? "unknown")
            ];
            const facts = [...new Set(values)].slice(0, MAX_FACTS)
                .map((text, index) => ({id: id + "." + (index + 1), text: text.slice(0, 160)}));
            return { id, method, facts };
        });
}

function option(value: unknown, checks: SupportedCheck[]): RawAnswer | undefined {
    const raw = object(value);
    if (!raw) return undefined;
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
    return { label, reason, consequence, currentCodeImpact, proposedCondition };
}

/** Method anchors that have no accepted, dismissed or unresolved decision for their current snapshot. */
export function undecidedAnchors(output: AnalyzerOutput, root: string): Anchor[] {
    const source = output.analysis.sourceFacts;
    if (!source) return [];
    return buildAnchors(source.methods).filter(anchor =>
        !output.memory.decisions.some(d =>
            d.source.patternId === DISCOVERY_PATTERN &&
            d.source.symbol === anchor.method.symbol &&
            path.resolve(root, d.source.file) === path.resolve(source.filePath) &&
            ["accepted","dismissed","unresolved"].includes(d.status) &&
            d.source.fingerprint === methodFingerprint(anchor.method)
        )
    );
}

export interface DiscoveryAugment {
    facts?: Record<string, string[]>;
    /** Provenance aligned index-for-index with `facts`. */
    sources?: Record<string, InvestigatedSource[]>;
}

/** Group the sources of the retrieved facts a question actually cited; uncited retrievals are not provenance. */
function citedProvenance(anchor: Anchor, ids: string[], augment?: DiscoveryAugment): InvestigatedSource[] {
    const grouped = new Map<string, InvestigatedSource>();
    for (const id of ids) {
        const match = new RegExp("^" + anchor.id + "\\.T(\\d+)$").exec(id);
        const source = match ? augment?.sources?.[anchor.id]?.[Number(match[1]) - 1] : undefined;
        const text = match ? anchor.facts.find(f => f.id === id)?.text : undefined;
        if (!source || !text) continue;
        const key = JSON.stringify([source.kind, source.relationship, source.file, source.symbol, source.decisionId ?? null, source.referenceName ?? null]);
        const entry = grouped.get(key) ?? {...source, cited: []};
        if (!entry.cited.includes(text)) entry.cited.push(text);
        grouped.set(key, entry);
    }
    // Close the path: a method reached through an intermediate is only as trustworthy as that link,
    // so the intermediate is recorded too, even when the question did not cite it.
    const all = augment?.sources?.[anchor.id] ?? [];
    for (let round = 0; round < 8; round++) {
        let grew = false;
        for (const source of [...grouped.values()]) {
            if (!source.via) continue;
            const present = [...grouped.values()].some(g => g.kind === "method" && g.symbol === source.via!.symbol && g.file === source.via!.file);
            const link = present ? undefined : all.find(a => a.kind === "method" && a.symbol === source.via!.symbol && a.file === source.via!.file);
            if (link) {
                grouped.set(JSON.stringify([link.kind, link.relationship, link.file, link.symbol, null, link.referenceName ?? null]), {...link, cited: []});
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
        other.file === source.file && other.symbol === source.symbol && cited.has(anchor.id + ".T" + (i+1)));
    for (const source of sources) {
        if (source.kind !== "method") continue;
        const [owner, signature] = source.symbol.split("#");
        if (!signature) continue;
        const short = owner.split(".").pop() + "#" + signature.split("(")[0];
        const escaped = short.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
        if (new RegExp("(^|[^\\w$])" + escaped + "(?=$|[^\\w$])").test(text) && !hasCitation(source)) {
            // If the same short name maps to several observed methods, a citation to
            // any of them is sufficient for this narrow check; no dispatch inference.
            if (!sources.some(other => other.kind === "method" &&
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
                   augment?: DiscoveryAugment): Promise<GeneratedQuestion[]> {
        const source = output.analysis.sourceFacts;
        if (!source || limit <= 0) return [];
        const relative = path.relative(root, source.filePath);
        if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return [];

        // Only method-targeted registered checks are compatible with a synthetic
        // discovery anchor. Existing replica checker depends on a real catalog detection.
        const checks = registeredChecks.filter(check => check.targetKind === "method");
        const anchors = undecidedAnchors(output, root);
        // Facts gathered by an optional investigation step. They are cited exactly like
        // the anchor's own facts and pass through the same validation below.
        for (const anchor of anchors) {
            (augment?.facts?.[anchor.id] ?? []).forEach((text, i) => {
                const source = augment?.sources?.[anchor.id]?.[i];
                anchor.facts.push({id: anchor.id + ".T" + (i + 1), text: text.slice(0, 160),
                    ...(source ? {origin:{file:source.file,symbol:source.symbol,relationship:source.relationship,
                        via:source.via,referenceName:source.referenceName,referenceMatch:source.referenceMatch}} : {})});
            });
        }
        if (!anchors.length) return [];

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
                note:"Lexical observations only, not resolved call targets or complete execution order."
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
        const prompt = `You are DevRecall, an engineering intent discovery assistant.

        Analyze the supplied code evidence and identify
        business rules, architectural assumptions, or failure scenarios
        that developers should explicitly confirm.
        
        Look for concerns involving:
        - Business invariants, ownership, eligibility, and state transitions.
        - Data integrity, transactions, and partial failures.
        - Reliability, retries, idempotency, and external dependencies.
        - Authorization, input validation, and data lifecycle.
        - Concurrency, ordering, scalability, and deployment assumptions.
        
        These categories are guidance, not an exhaustive list.
        Discover new categories when supported by evidence.
        
        For each concern:
        1. Identify a concrete scenario in which the implementation could fail.
        2. Explain the potential consequence for this application.
        3. Ask what behavior or guarantee the developer intends.
        4. Offer two or three meaningful alternative intentions.
        5. Propose a supported monitoring condition when applicable;
           otherwise use null.
        
        Prioritize evidence when making ANY judgement.
        Use exact anchor and evidence IDs.Identify implementation-level decisions and business logic
implied by the supplied code.

Discover dependencies, constraints, invariants, and assumptions
that future code changes could invalidate.

Ground each concern in observable implementation evidence.
Call context describes redacted syntactic nesting, not runtime guarantees.
Missing context is not evidence of a missing guard.
Do not invent requirements or speculate about unsupported
failure scenarios.

Ask the developer to confirm the intended behavior wherever
the code implies a meaningful but unconfirmed requirement.

Explain how the current implementation relates to that
requirement and what could break it in the future.
        
        Use kebab-case category and concernKey identifiers without prefixes.
        Never invent verification checks.
        
        Return JSON matching the supplied schema, with at most
        ${Math.min(limit, 2)} questions, one per method.
        Return {"questions":[]} if no meaningful concern exists.
        OUTPUT REQUIREMENTS:

Return a JSON object with a "questions" array.

Each question contains:
- anchor: exact method anchor ID.
- evidenceIds: supporting evidence IDs.
- category: broad engineering category in kebab-case.
- concernKey: specific reusable concern identifier in kebab-case.
- impact: high, medium, or low.
- confidence: high, medium, or low.
- question: application-specific developer intent question.
- explanation: concrete failure scenario and its consequences.
- options: two or three distinct developer intentions.

Each option contains:
- label
- reason
- consequence
- currentCodeImpact
- proposedCondition (supported condition or null)

Do not prefix identifiers with "discovery:".
New categories and concern identifiers are encouraged.

Return at most ${Math.min(limit, 2)} questions, one per method.
Return {"questions":[]} if no meaningful concern exists.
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

        const raw = object(await this.provider.generate(prompt, DISCOVERY_SCHEMA));
        console.log(
            "Raw discovery response:",
            JSON.stringify(raw, null, 2)
        );
        if (!Array.isArray(raw?.questions)) throw new Error("Invalid discovery response: questions array required.");
        const candidates: { result: GeneratedQuestion; score: number }[] = [];
        const reject = (why: string, anchorId?: string) =>
            console.log("DevRecall: discovery question rejected" + (anchorId ? " (" + anchorId + ")" : "") + ": " + why);
        for (const value of raw.questions.slice(0, 3)) {
            const q = object(value);
            if (!q) { reject("question is not an object"); continue; }
            const anchor = anchors.find(a => a.id === q.anchor);
            const tag = String(q.anchor);
            const key = slug(q.concernKey), category = slug(q.category);
            const question = string(q.question), explanation = string(q.explanation);
            if (!anchor) { reject("unknown anchor " + tag); continue; }
            if (!key || !category) { reject("invalid concernKey or category", tag); continue; }
            if (!question || !explanation) { reject("missing question or explanation", tag); continue; }
            if (q.confidence !== "high") { reject("confidence is " + String(q.confidence) + ", not high", tag); continue; }
            if (!["high","medium"].includes(String(q.impact))) { reject("impact is " + String(q.impact), tag); continue; }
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
            if (!behavioral.some(fact => /^(Call:|Explicit annotation:|Statement kind:|Related (?:callee|caller|method|reference) \S+: (?:Call context:|Lexical call \d+:|Explicit annotation:))/.test(fact))) {
                reject("no behavioral evidence (a return type, modifier or same-name candidate alone is not enough)", tag); continue;
            }
            if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 3) { reject("needs two or three options", tag); continue; }
            const options = q.options.map(value => option(value, checks));
            if (options.some(a => !a)) { reject("an option is malformed", tag); continue; }
            const validOptions = options as RawAnswer[];
            if (new Set(validOptions.map(a => a.label.toLowerCase())).size !== validOptions.length ||
                validOptions.some(a => /^(not sure|not relevant)$/i.test(a.label))) { reject("options are duplicated or non-committal", tag); continue; }
            // Deterministic guard against exact known consideration IDs and repeated question text.
            if (catalogQuestions.some(c => c.detection.symbol === anchor.method.symbol &&
                (c.question.considerationId === key || c.question.question.toLowerCase() === question.toLowerCase())) ||
                output.memory.decisions.some(d => d.source.symbol === anchor.method.symbol &&
                    path.resolve(root,d.source.file) === path.resolve(source.filePath) &&
                    d.status === "accepted" && d.considerationId === key)) { reject("duplicates a known concern or an accepted decision", tag); continue; }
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
                        impact:q.impact, confidence:q.confidence,
                        ...(investigated.length ? { investigated } : {}) } },
                question: { category, considerationId:"discovery:" + key, question, explanation,
                    options:validOptions }
            };
            if (!isQuestionReviewed(result,output,root)) {
                candidates.push({result, score:q.impact === "high" ? 2 : 1});
            }
        }
        const seen = new Set<string>();
        return candidates.sort((a,b) => b.score-a.score).filter(({result}) => {
            if (seen.has(result.detection.symbol)) return false;
            seen.add(result.detection.symbol);
            return true;
        }).slice(0, Math.min(limit,2)).map(({result}) => result);
    }
}
