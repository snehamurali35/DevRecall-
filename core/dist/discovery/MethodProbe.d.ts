import type { AIProvider } from "../ai/AIProvider.js";
import type { DependencyIndex } from "../dependencies/DependencyIndex.js";
import type { AnalyzerOutput, SourceFacts } from "../models/Analysis.js";
import type { Decision } from "../models/Decision.js";
import type { LogicDecision } from "./SpecificQuestions.js";
import { type AnalysisToolbox } from "../semantic/AnalysisToolbox.js";
import type { Anchor, ProbedMethod } from "./DiscoveryService.js";
import { type MethodCase } from "./MethodCases.js";
import type { InvestigatedSource } from "./Provenance.js";
/**
 * Looks into one method before a question about it is written, with the means of historical verification:
 * the interpreter runs it on example inputs, both versions are compared when it just changed, and the model
 * writes functions that search the project or try inputs. They run in the same sandbox, over analyzer facts only.
 */
export interface ProbeOptions {
    /** The file as it was when the developer was last asked about it. Without it nothing counts as changed. */
    before?: SourceFacts;
    /** Methods to ask about; the others were asked about before and did not change. */
    only?: ReadonlySet<string>;
    /** Decisions that historical verification reported as possibly broken. */
    conflicting?: ReadonlySet<string>;
    /** Methods that were not asked about because a warning was open. */
    waited?: ReadonlySet<string>;
    /** Each method takes two to four model calls. Changed methods are taken first. */
    maxMethods?: number;
    /** Cheap check that a file still matches the index. */
    isCurrent?: (file: string) => Promise<boolean>;
    /** Approved analyses can be used here too, and functions that worked are recorded for reuse. */
    toolbox?: AnalysisToolbox;
    /** True when a newer save makes the rest of the work pointless. */
    superseded?: () => boolean;
    /** The method was handled, with or without a question. */
    onAsked?: (symbol: string) => void;
    /** Nothing was asked, only because the answers of the model had a wrong form. */
    onRefused?: (symbol: string) => void;
    /** Decisions that were found but not asked about yet. They are to be kept, and can be given back as `open`. */
    onOpen?: (symbol: string, decisions: LogicDecision[]) => void;
    /** Ask about these decisions, found earlier in the same code, without reading the file again. */
    open?: ReadonlyMap<string, LogicDecision[]>;
    onStep?: (step: ProbeStep) => void;
    /** Ask only what the code cannot tell, with answers that later code can be checked against. */
    checked?: boolean;
    /** Clear rules that were read from the code and are recorded without asking. */
    onFacts?: (facts: Decision[]) => void | Promise<void>;
}
export interface ProbeStep {
    method: string;
    question: string;
    code?: string;
    params?: Record<string, string>;
    outcome: string;
}
export interface ProbeResult extends ProbedMethod {
    findings: {
        text: string;
        source: InvestigatedSource | undefined;
    }[];
}
export declare const brokenText: ({ then, says, inputs, before, after }: NonNullable<ProbedMethod["broken"]>[number]) => string;
/** 19 * 20 / 100 is 3 in a method that returns an int, but the simulator divides without rounding. Examples that divide evenly are shown first. */
export declare function wholeResults(examples: Pick<ProbeResult, "cases" | "change"> & {
    trials: MethodCase[];
}, returnType: string | undefined): typeof examples;
/** The one condition, result or call that is written differently now: the detail a question can be about. */
export declare function expressionChange(before: string[], after: string[]): string | undefined;
/** Handing back a field, or storing one, holds no decision worth a question. */
export declare const isAccessor: ({ method }: Pick<Anchor, "method">) => boolean;
export declare class MethodProbe {
    private readonly provider;
    private readonly index;
    private readonly options;
    constructor(provider: AIProvider, index: DependencyIndex, options: ProbeOptions);
    probe(anchor: Anchor, output: AnalyzerOutput, root: string, file: string, linked: string[], logic?: LogicDecision[], known?: boolean): Promise<ProbeResult>;
    private earlier;
    private report;
    private investigate;
    private remember;
    /** Once the file is read, a question has its topic. A function is written only for what has to be known about other code. */
    private needed;
    /** Methods that use the same data, or that the method calls. */
    private related;
    private prompt;
}
