import type { AIProvider } from "../../ai/AIProvider.js";
import type { GeneratedQuestion } from "../../ai/QuestionGenerator.js";
import type { SupportedCheck } from "../../memory/MonitoringCondition.js";
import type { AnalyzerOutput } from "../../models/Analysis.js";
import type { DependencyIndex } from "../../dependencies/DependencyIndex.js";
import { type ProbeOptions } from "../MethodProbe.js";
import { type Lookup } from "./AgentWorkspace.js";
export interface AgentStep {
    step: number;
    lookup?: Lookup;
    outcome: string;
}
export interface AgenticOptions {
    index: DependencyIndex;
    /** Hard cap on investigation lookups; the final discovery call is additional. */
    maxSteps?: number;
    /**
     * Verifies (and may refresh) a linked file before its facts are used as evidence.
     * Facts from files that cannot be verified current are never offered to the model.
     */
    isFresh?: (file: string) => Promise<boolean>;
    /** Visible trace of what the agent looked at, for logging and review. */
    onStep?: (step: AgentStep) => void;
    /**
     * Look into every method on its own, by running it and with functions the model writes, and ask only about
     * concrete cases. Replaces the model-selected lookups.
     */
    probe?: ProbeOptions;
}
/** How the answer "This can't happen" is remembered, followed by the moment it is about. */
export declare const CANNOT_HAPPEN = "This can't happen:";
/**
 * Investigate-then-discover. A bounded loop of read-only lookups gathers
 * cross-method evidence and remembered decisions; the existing discovery call
 * then runs unchanged, with that evidence citable and validated like any other.
 * The agent cannot create decisions, execute code, read files or reach the network.
 * Any failure degrades to ordinary single-shot discovery.
 */
export declare class AgenticDiscoveryService {
    private readonly provider;
    private readonly options;
    constructor(provider: AIProvider, options: AgenticOptions);
    generate(output: AnalyzerOutput, root: string, registeredChecks: SupportedCheck[], catalogQuestions: GeneratedQuestion[], limit: number): Promise<GeneratedQuestion[]>;
    /** One method at a time: a small model asks about details only when it does not have to divide its attention. */
    private probeMethods;
    /** The explanation of the file. What was finished before an answer broke off is kept, and without any choice in it the model is asked once more, for the choices alone. */
    private explain;
    /** The model reads the whole file and names the decisions its logic rests on, for the methods they show in. */
    private readLogic;
    private investigate;
    private stepPrompt;
}
