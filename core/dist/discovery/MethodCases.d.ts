import { type AnalysisData } from "../semantic/AnalysisSandbox.js";
/**
 * What a method does on concrete inputs, computed before anyone is asked about it. A question such as
 * "is validation sufficient?" cannot be answered precisely; "at 100 there is no discount, at 101 there is:
 * is 100 included?" can. The interpreter is the one historical verification uses to compare two versions.
 */
export interface MethodCase {
    /** Only the inputs that matter for the result. */
    inputs: string;
    result: string;
    /** Why this case was picked. */
    note: string;
    /** What the earlier version did on the same inputs, when the method changed. */
    before?: string;
}
/** `trials` are further runs, to test rules on. They are not shown to the model. */
export interface MethodCases {
    cases: MethodCase[];
    trials: MethodCase[];
    undecided: string | null;
}
/** The simulator's stand-in for "a value the code does not name". */
export declare const plainValues: (text: string) => string;
export declare function methodCases(data: AnalysisData): Promise<MethodCases>;
