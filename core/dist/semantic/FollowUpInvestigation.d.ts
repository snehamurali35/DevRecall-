import type { AIProvider } from "../ai/AIProvider.js";
import type { DependencyIndex, MethodEntry } from "../dependencies/DependencyIndex.js";
import { type SemanticEvidence, type SemanticReviewJob } from "./SemanticEvidence.js";
import { type ReaderEffect } from "./ReaderCheck.js";
import { type AnalysisData, type VersionComparison } from "./AnalysisSandbox.js";
import { type AnalysisToolbox } from "./AnalysisToolbox.js";
/**
 * Second look before a review that found no conflict is accepted.
 *
 * The model receives the facts and the delta and says whether they are enough to tell if the
 * change broke the remembered requirement. If not, it asks new questions and supplies what is
 * needed to answer them: a before/after scenario, a lookup of linked methods, an approved analysis
 * from the toolbox, or a new analysis function it writes itself. Written functions only ever run in
 * AnalysisSandbox, over analyzer facts.
 */
export interface FollowUpOptions {
    /** Enables caller/callee checks. Without it only before/after scenarios are available. */
    index?: DependencyIndex;
    /** Linked files must be verified current before their facts are used. */
    isFresh?: (file: string) => Promise<boolean>;
    /** Cheap check that a file still matches the index, for project-wide analyses. Defaults to isFresh. */
    isCurrent?: (file: string) => Promise<boolean>;
    /** Records missing capabilities and supplies approved analyses. */
    toolbox?: AnalysisToolbox;
    onStep?: (step: FollowUpStep) => void;
    /**
     * Test aid: always run the follow-up, even after a first-pass conflict, and make the first
     * round write code. It shows what the model does when it has to; it says nothing about how
     * often it would ask by itself.
     */
    requireAnalysis?: boolean;
    /** For the evaluation: everything except generated and saved functions, to measure what they add. */
    withoutAnalysis?: boolean;
}
export type FollowUpCheck = {
    kind: "scenario";
    call: string;
    assume: Record<string, boolean>;
} | {
    kind: "callers" | "callees";
}
/** A rule the model wrote; DevRecall ran both versions and decided. `then` runs after the changed method. */
 | {
    kind: "rule";
    code: string;
    then?: string;
} | {
    kind: "tool" | "code";
    name: string;
    params: Record<string, string>;
    code: string;
};
export interface FollowUpStep {
    origin: "built-in" | "model";
    question: string;
    check?: FollowUpCheck;
    outcome: string;
    /** For the model only: what to correct in a function that failed or found nothing. */
    hint?: string;
}
export interface FollowUpFindings {
    steps: FollowUpStep[];
    /** Evidence to add to the review; "probe" facts already describe both versions. */
    evidence: SemanticEvidence[];
    /** Probe IDs whose result differs between the recorded and current version. */
    changedIds: Set<string>;
    /** What the model said it still lacked after its last round; undefined once it had enough. */
    missing?: string;
    /** False when the model could not be asked, so its silence means nothing. */
    asked: boolean;
    /** Changes touching the remembered intent. While any exist, "no conflict" cannot be concluded. */
    unresolved: string[];
    /** What the changed value does to the code the requirement names, computed from its conditions. */
    readers: (ReaderEffect & {
        id: string;
    })[];
    /** Rules written for this requirement or found by DevRecall, and whether the current version still obeys them. */
    rules: {
        id: string;
        kind: "broken" | "holds";
        imprecise: boolean;
        text: string;
        builtIn?: boolean;
    }[];
    /** The built-in comparison. It is no answer to what the model asked for. */
    behavior?: string;
}
/** Evidence the investigation found, beyond comparing the two versions. */
export declare const gathered: (findings: FollowUpFindings) => SemanticEvidence[];
/** True when a condition, guard or boolean value differs from the recorded version. */
export declare function conditionChanged(job: SemanticReviewJob): boolean;
/** For checks the model wrote: it has to be told what to correct. */
export declare const unsuccessful: (step: FollowUpStep) => boolean;
/** Both versions, run on the same example inputs before any verdict is accepted. */
export interface BehaviorCheck {
    data: AnalysisData;
    comparison?: VersionComparison;
    /** Every example was decided and identical, and nothing outside the method body changed. */
    equivalent: boolean;
    text?: string;
    /** Equivalent, and the examples left no condition or limit untried. */
    settled?: boolean;
    /** Everything recorded still happens in the same order; the calls that came in are not what the requirement speaks of. */
    onlyAdded?: string;
    /** The change does not reach the cases a limit in the requirement is about. */
    unaffected?: string;
}
/**
 * A requirement confirmed as "use optimistic locking" often mentions the property being protected,
 * so shared words make any change to that property look relevant. It is about how writes are
 * coordinated: a change with no trace of that on either side cannot show it was broken.
 */
export declare function outsideLockingConcern(job: SemanticReviewJob): boolean;
/**
 * Methods of classes the requirement names in words ("the nightly archive job" names ArchiveJob)
 * that appear nowhere in the evidence. A verdict about them would be a guess.
 */
export declare function unseenCode(job: SemanticReviewJob, index: DependencyIndex | undefined): MethodEntry[];
/**
 * Other code that uses a property whose written value changed. Whether the new value is right can
 * depend on it: a new status is a problem only if a reader still looks for the old one.
 */
export declare function propertyUsers(job: SemanticReviewJob, index: DependencyIndex | undefined): MethodEntry[];
/** Marks an example whose input came from a generated function and whose results came from DevRecall. */
export declare const GENERATED_TEST = "Generated test with ";
/**
 * What a first-pass conflict still rests on, or undefined when the facts already show it: a
 * changed condition on what the requirement is about can be judged without other code.
 */
export declare function unverifiedConflict(job: SemanticReviewJob, index: DependencyIndex | undefined, modelNeedsOtherCode: boolean): string | undefined;
/** True when a computed difference mentions what the requirement is about. */
export declare function deltaTouchesIntent(job: SemanticReviewJob): boolean;
export declare class FollowUpInvestigator {
    private readonly provider;
    private readonly options;
    constructor(provider: AIProvider, options?: FollowUpOptions);
    /** Costs no model call. */
    compare(job: SemanticReviewJob): Promise<BehaviorCheck>;
    /** @param verify a first review already found a conflict in the facts: test it with a rule before it is reported. */
    investigate(job: SemanticReviewJob, suspicion?: string, behavior?: BehaviorCheck, askModel?: boolean, verify?: boolean): Promise<FollowUpFindings>;
    /** Whatever the model found, the second review sees the analyzer's own facts about the code the requirement names. */
    private addUnseenCode;
    /** Always asked, whatever the model does: did the change alter when an affected call is reached? */
    private builtInChecks;
    private describeComparison;
    private modelQuestions;
    /** Progress that is not a question, for the log only. */
    private trace;
    /** The model says what must be true; DevRecall picks the inputs, runs both versions and decides. */
    private rule;
    private analysis;
    private remember;
    /** Correcting code is a small task. In the full prompt a small model loses the one line that says what was wrong. */
    private correctionPrompt;
    private prompt;
}
