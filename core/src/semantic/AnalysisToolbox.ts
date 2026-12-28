import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { MAX_CODE, runAnalysis, runGrounded, type AnalysisData, type AnalysisResult } from "./AnalysisSandbox.js";

/**
 * Investigation functions DevRecall has needed, kept beside decisions.json so a team can review
 * them like any other change. A need is recorded each time a review lacks a capability; a working
 * function answering it becomes a proposal; only a proposal that passes its tests AND is approved
 * by the developer is offered to later investigations.
 */
export interface AnalysisDraft {
    name: string;
    description: string;
    params: Record<string, string>;
    code: string;
}
export interface AnalysisProposal extends AnalysisDraft {
    status: "proposed" | "approved" | "rejected";
    /** Hash of the approved code; editing the file afterwards withdraws the approval. */
    approvedHash?: string;
    example: { data: AnalysisData; expected: AnalysisResult };
}
export interface AnalysisNeed {
    id: string;
    need: string;
    questions: string[];
    decisionIds: string[];
    /** Distinct code changes that needed this, not the number of model calls. */
    count: number;
    snapshots: string[];
    lastOutcome: string;
    proposal?: AnalysisProposal;
}
export interface ToolboxFile { schemaVersion: 1; needs: AnalysisNeed[] }
export interface AnalysisTest { name: string; passed: boolean; detail: string }

export interface NeedReport {
    need: string;
    question: string;
    decisionId: string;
    snapshotKey: string;
    outcome: string;
    /** A draft that ran and produced findings from real code. */
    working?: { draft: AnalysisDraft; data: AnalysisData; result: AnalysisResult };
}

export const TOOLBOX_FILE = "devrecall-analyses.json";
/** One occurrence may be a one-off; a second different change shows the capability is worth keeping. */
export const REVIEW_THRESHOLD = 2;
const MAX_NEEDS = 50;
const MAX_EXAMPLE = 60_000;
const NAME = /^[a-z][a-z0-9-]{2,39}$/;

export const codeHash = (draft: AnalysisDraft) => "sha256:" + createHash("sha256")
    .update(JSON.stringify([draft.name, draft.description, Object.keys(draft.params).sort(), draft.code])).digest("hex");

export function analysisName(text: string): string {
    const name = text.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
    return NAME.test(name) ? name : "analysis";
}

const FILLER = new Set(["the","and","whether","need","know","this","that","with","for","from","are","was","does","did","can","not","any",
    "has","have","been","now","still","must","should","where","when","which","what","method","methods","code","change","changed"]);
const terms = (text: string) => new Set((text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []).filter(word => !FILLER.has(word)));
function similar(a: string, b: string): boolean {
    const x = terms(a), y = terms(b);
    const shared = [...x].filter(word => y.has(word)).length;
    return shared > 0 && shared / (x.size + y.size - shared) >= 0.5;
}

/** A model sometimes answers "," where it should say what it needs. */
const says = (text: string) => terms(text).size > 0;
const compact = (code: string) => code.replace(/\s+/g, "");

/** A function that has names of this project written into its code looks into one rule. Nothing else can use it. */
export function oneOff(code: string, { methods }: Pick<AnalysisData, "methods">): boolean {
    const names = new Set(methods.flatMap(method => [method.name, method.owner, method.symbol, ...[...method.reads ?? [], ...method.writes ?? []].flatMap(key => [key, key.split("#").pop()!])]));
    return [...code.matchAll(/(["'`])([\w$.#]+)\1/g)].some(([, , text]) => names.has(text!) || /^[\w$.]*[A-Z]\w*\.[A-Z][A-Z0-9_]+$/.test(text!));
}

const usable = (need: AnalysisNeed) => need.proposal?.status === "approved" && need.proposal.approvedHash === codeHash(need.proposal);

export class AnalysisToolbox {
    private static readonly writes = new Map<string, Promise<unknown>>();
    readonly filePath: string;

    constructor(projectRoot: string) { this.filePath = path.resolve(projectRoot, TOOLBOX_FILE); }

    async load(): Promise<ToolboxFile> {
        let text: string;
        try {
            text = await readFile(this.filePath, "utf-8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, needs: [] };
            throw error;
        }
        const file = JSON.parse(text) as ToolboxFile;
        const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
        const valid = file?.schemaVersion === 1 && Array.isArray(file.needs) && file.needs.every(need => need &&
            typeof need.id === "string" && typeof need.need === "string" && Number.isInteger(need.count) &&
            strings(need.questions) && strings(need.decisionIds) && strings(need.snapshots) &&
            (need.proposal === undefined || (typeof need.proposal.name === "string" && NAME.test(need.proposal.name) &&
                typeof need.proposal.description === "string" && typeof need.proposal.code === "string" && need.proposal.code.length <= MAX_CODE &&
                Boolean(need.proposal.params) && typeof need.proposal.params === "object" &&
                Array.isArray(need.proposal.example?.data?.methods) && strings(need.proposal.example?.expected?.findings))));
        // Never overwrite a file that cannot be understood.
        if (!valid) throw new Error("Invalid " + TOOLBOX_FILE + " format.");
        return file;
    }

    /** Functions later investigations may call by name. */
    async approved(): Promise<AnalysisDraft[]> {
        return (await this.load()).needs.filter(usable).map(need => need.proposal!);
    }

    /** What the developer can review: functions that others can use too, each with words that say what it is for. */
    async reviewable(): Promise<AnalysisNeed[]> {
        return (await this.load()).needs.filter(need => need.proposal && (need.proposal.status === "approved" || !oneOff(need.proposal.code, need.proposal.example.data)))
            .map(need => says(need.need) ? need : { ...need, need: need.questions.find(says) ?? "No description was given" });
    }

    /** Recurring needs whose proposal is waiting for the developer. */
    async readyForReview(threshold = REVIEW_THRESHOLD): Promise<AnalysisNeed[]> {
        return (await this.reviewable()).filter(need => need.count >= threshold && !usable(need) &&
            need.proposal!.status !== "rejected");
    }

    async record(given: NeedReport): Promise<AnalysisNeed> {
        const report = says(given.need) ? given : { ...given, need: given.question };
        const code = report.working && compact(report.working.draft.code);
        return this.change(file => {
            let need = file.needs.find(item => similar(item.need, report.need)) ??
                file.needs.find(item => item.proposal && compact(item.proposal.code) === code);
            if (!need) {
                need = { id: "NEED-" + randomUUID(), need: report.need.slice(0, 240), questions: [], decisionIds: [], count: 0, snapshots: [], lastOutcome: "" };
                file.needs.push(need);
            }
            // Re-reviewing the same change is not new demand.
            if (!need.snapshots.includes(report.snapshotKey)) {
                need.count++;
                need.snapshots = [...need.snapshots, report.snapshotKey].slice(-10);
            }
            need.questions = [...new Set([...need.questions, report.question])].slice(-5);
            need.decisionIds = [...new Set([...need.decisionIds, report.decisionId])].slice(-10);
            need.lastOutcome = report.outcome.slice(0, 300);
            const replaced = need.proposal?.status === "proposed" && oneOff(need.proposal.code, need.proposal.example.data);
            if (report.working && (!need.proposal || replaced) && !oneOff(report.working.draft.code, report.working.data)) {
                const { draft, data, result } = report.working;
                const example = shrinkExample(data, result);
                if (JSON.stringify(example).length <= MAX_EXAMPLE) {
                    const taken = new Set(file.needs.map(item => item.proposal?.name));
                    let name = draft.name;
                    for (let i = 2; taken.has(name); i++) name = draft.name.slice(0, 36) + "-" + i;
                    need.proposal = { ...draft, description: says(draft.description) ? draft.description : need.need, name, status: "proposed", example: { data: example, expected: result } };
                }
            }
            if (file.needs.length > MAX_NEEDS) {
                const current = need;
                const expendable = file.needs.filter(item => item !== current && !item.proposal).sort((a, b) => a.count - b.count)[0];
                if (expendable) file.needs.splice(file.needs.indexOf(expendable), 1);
            }
            return need;
        });
    }

    /** What a proposal must pass before it can be approved. */
    async test(proposal: AnalysisProposal): Promise<AnalysisTest[]> {
        const { data, expected } = proposal.example;
        const first = await runGrounded(proposal.code, data, proposal.params);
        const second = await runAnalysis(proposal.code, data, proposal.params);
        const empty = await runAnalysis(proposal.code, { ...data, before: null, methods: [], delta: [] }, proposal.params);
        const noParams = Object.keys(proposal.params).length
            ? await runAnalysis(proposal.code, data, Object.fromEntries(Object.keys(proposal.params).map(key => [key, "doesNotExist"]))) : undefined;
        const found = first.kind === "found" ? first.result.findings : [];
        const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
        return [
            { name: "Finds the recorded example again", passed: same(found, expected.findings),
                detail: first.kind === "error" ? first.error : found.length + " finding(s), " + expected.findings.length + " expected" },
            { name: "Gives the same result every time", passed: second.ok && same(second.result.findings, found),
                detail: second.ok ? "Two runs compared" : second.error },
            { name: "Copes with a missing earlier version and an empty project", passed: empty.ok, detail: empty.ok ? "No error" : empty.error },
            ...(noParams ? [{ name: "Uses its parameters instead of fixed names", passed: noParams.ok && !same(noParams.result.findings, found),
                detail: noParams.ok ? "Compared with names that do not exist" : noParams.error }] : [])
        ];
    }

    /** Approval is refused unless every test passes on the exact code the developer was shown. */
    async approve(id: string, reviewedHash: string): Promise<AnalysisTest[]> {
        const need = (await this.load()).needs.find(item => item.id === id);
        if (!need?.proposal || codeHash(need.proposal) !== reviewedHash) throw new Error("The proposal changed since it was shown. Review it again.");
        const tests = await this.test(need.proposal);
        if (tests.some(test => !test.passed)) return tests;
        await this.change(file => {
            const latest = file.needs.find(item => item.id === id);
            if (!latest?.proposal || codeHash(latest.proposal) !== reviewedHash) throw new Error("The proposal changed since it was shown. Review it again.");
            latest.proposal.status = "approved";
            latest.proposal.approvedHash = reviewedHash;
        });
        return tests;
    }

    async reject(id: string): Promise<void> {
        await this.change(file => {
            const need = file.needs.find(item => item.id === id);
            if (need?.proposal) { need.proposal.status = "rejected"; delete need.proposal.approvedHash; }
        });
    }

    /** Serialized within this process, like DecisionStore. */
    private async change<T>(apply: (file: ToolboxFile) => T): Promise<T> {
        const previous = AnalysisToolbox.writes.get(this.filePath) ?? Promise.resolve();
        const write = previous.catch(() => undefined).then(async () => {
            const file = await this.load();
            const result = apply(file);
            const temporary = `${this.filePath}.${randomUUID()}.tmp`;
            try {
                await writeFile(temporary, JSON.stringify(file, null, 2) + "\n", "utf-8");
                await rename(temporary, this.filePath);
            } finally {
                await rm(temporary, { force: true });
            }
            return result;
        });
        AnalysisToolbox.writes.set(this.filePath, write);
        try {
            return await write;
        } finally {
            if (AnalysisToolbox.writes.get(this.filePath) === write) AnalysisToolbox.writes.delete(this.filePath);
        }
    }
}

/** Keep the methods the findings mention, plus a few others so the function still has to choose. */
function shrinkExample(data: AnalysisData, result: AnalysisResult): AnalysisData {
    const text = result.findings.join("\n");
    const mentioned = data.methods.filter(method => text.includes(method.name));
    const others = data.methods.filter(method => !mentioned.includes(method)).slice(0, 5);
    return { ...data, methods: data.methods.filter(method => mentioned.includes(method) || others.includes(method)) };
}
