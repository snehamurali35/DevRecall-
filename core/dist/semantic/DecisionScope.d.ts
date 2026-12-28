import type { MethodFacts } from "../models/Analysis.js";
import type { Decision, DecisionScope, GovernedStep } from "../models/Decision.js";
/**
 * Which part of a method a decision governs. Three rewards in one method are three decisions, so a method is read as steps:
 * something it does, all conditions on the way there, and the statements its values come from. Names of local variables and the
 * way an early return is written make no difference.
 */
interface Step extends GovernedStep {
    /** The statement and its conditions as written, to find what a question or a rule speaks of. */
    raw: string;
    rawWhen: string;
    rawFeeds?: string[];
    /** Only the conditions around it, without earlier returns. */
    rawOwn: string;
}
export interface MethodSteps {
    steps: Step[];
    /** Conditions with nothing recorded inside, such as "if (x) continue;". */
    loose: string[];
    /** All calls in their order, as written. */
    calls: string[];
    /** False when a statement is missing or hidden: then nothing can be concluded from what is the same. */
    complete: boolean;
}
export declare function stepsOf(method: MethodFacts): MethodSteps;
/** Scopes saved before a collecting step was told apart from what it collects. */
export declare function withoutCollectors(scope: DecisionScope): DecisionScope;
/**
 * The steps a rule speaks of. `detail` is the code the question was about: it decides between steps that the rule could mean both,
 * and is all there is for a rule in business words.
 */
export declare function scopeOf(method: MethodFacts, requirement: string, detail?: string, written?: ReturnType<typeof methodText>): DecisionScope;
/** Whether a run of the method did what the decision is about; undefined when that cannot be told. */
export declare function happens({ subjects }: DecisionScope, result: string): boolean | undefined;
/** A method in the text of its file; undefined when it is not found. */
export declare function methodText(code: string | null | undefined, method: MethodFacts | undefined): {
    text: string;
    startLine: number;
    endLine: number;
} | undefined;
/** Says for every linked method which part it plays, once the methods around a decision are known. */
export declare function linkDependencies(decision: Decision): void;
export {};
