import type { AIProvider } from "../ai/AIProvider.js";
import { type CheckResult, type CodeCheck, type CodeEvent, type Project } from "./CodeChecks.js";
export interface Rule {
    rule: string;
    line: string;
    evidence: string[];
    checks: CodeCheck[];
}
export interface OpenAnswer {
    label: string; /** The rule that is saved. */
    rule: string; /** What later code is searched for, in words. */
    looksFor: string;
    checks: CodeCheck[];
    evidence: string[];
    today: CheckResult;
    why: string;
}
export interface OpenQuestion {
    kind: Topic["kind"];
    key: string; /** The line it is about, and all lines that show it. */
    line: string;
    places: string[];
    question: string;
    found: string;
    answers: OpenAnswer[];
    ownWords?: boolean;
}
export interface Findings {
    rules: Rule[];
    questions: OpenQuestion[]; /** What was found and not asked, with the reason. */
    left: string[];
}
interface OpenTopic {
    kind: "open";
    line: string;
    situation: string;
    who: string;
    next: string;
    event: CodeEvent;
    says: string;
    moment: string; /** The method it happens in. */
    own?: string;
    actions: string[];
    notes: string[];
    found: string[];
    rank: number;
}
interface MismatchTopic {
    kind: "mismatch";
    line: string;
    second: string;
    firstSays: string;
    secondSays: string;
    places: {
        file: string;
        method: string;
        terms: string[];
    }[];
    terms: string[];
    rank: number;
}
interface ReasonTopic {
    kind: "reason";
    line: string;
    choice: string; /** `choice` is a rule that was compared with the code. */
    sure: boolean; /** What the code itself says. */
    code: string;
    more: string;
    less: string;
    rules: [string, string]; /** The start of each answer, so that it says what is saved. */
    says: [string, string]; /** What later code is searched for, in words. */
    looks: [string, string];
    checks: [CodeCheck, CodeCheck];
    seen: string[];
    rank: number;
}
type Topic = OpenTopic | MismatchTopic | ReasonTopic;
export interface ReadOptions {
    /** Names of the files to show, the saved one first. */
    files: string[];
    /** Lines that are new or changed. Only these are asked about. */
    changed: string[];
    readme?: string;
    /** Rules and checks of decisions that exist, and the keys of questions that were answered. */
    decided?: {
        rules: string[];
        checks: CodeCheck[];
        keys: ReadonlySet<string>;
    };
    /** Shown to the model. All lines of the files when it is missing. */
    visible?: ReadonlySet<string>;
    max?: number;
    note?: (text: string) => void;
    stop?: () => boolean;
}
/** One saved file: follow what its logic leads to, record the clear rules, and ask about at most `max` different things. */
export declare function readOpenQuestions(provider: AIProvider, project: Project, { files, changed: all, readme, decided: known, visible, max, note, stop }: ReadOptions): Promise<Findings>;
/** Something handles the moment now. Whether it does what was wanted is asked, and from then on the call it makes is what is checked. */
export declare function wantedDone(provider: AIProvider, check: Extract<CodeCheck, {
    kind: "after";
}>, project: Project): Promise<CodeCheck>;
export {};
