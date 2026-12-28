import { type AnalysisData, type AnalysisResult } from "./AnalysisSandbox.js";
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
    example: {
        data: AnalysisData;
        expected: AnalysisResult;
    };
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
export interface ToolboxFile {
    schemaVersion: 1;
    needs: AnalysisNeed[];
}
export interface AnalysisTest {
    name: string;
    passed: boolean;
    detail: string;
}
export interface NeedReport {
    need: string;
    question: string;
    decisionId: string;
    snapshotKey: string;
    outcome: string;
    /** A draft that ran and produced findings from real code. */
    working?: {
        draft: AnalysisDraft;
        data: AnalysisData;
        result: AnalysisResult;
    };
}
export declare const TOOLBOX_FILE = "devrecall-analyses.json";
/** One occurrence may be a one-off; a second different change shows the capability is worth keeping. */
export declare const REVIEW_THRESHOLD = 2;
export declare const codeHash: (draft: AnalysisDraft) => string;
export declare function analysisName(text: string): string;
/** A function that has names of this project written into its code looks into one rule. Nothing else can use it. */
export declare function oneOff(code: string, { methods }: Pick<AnalysisData, "methods">): boolean;
export declare class AnalysisToolbox {
    private static readonly writes;
    readonly filePath: string;
    constructor(projectRoot: string);
    load(): Promise<ToolboxFile>;
    /** Functions later investigations may call by name. */
    approved(): Promise<AnalysisDraft[]>;
    /** What the developer can review: functions that others can use too, each with words that say what it is for. */
    reviewable(): Promise<AnalysisNeed[]>;
    /** Recurring needs whose proposal is waiting for the developer. */
    readyForReview(threshold?: number): Promise<AnalysisNeed[]>;
    record(given: NeedReport): Promise<AnalysisNeed>;
    /** What a proposal must pass before it can be approved. */
    test(proposal: AnalysisProposal): Promise<AnalysisTest[]>;
    /** Approval is refused unless every test passes on the exact code the developer was shown. */
    approve(id: string, reviewedHash: string): Promise<AnalysisTest[]>;
    reject(id: string): Promise<void>;
    /** Serialized within this process, like DecisionStore. */
    private change;
}
