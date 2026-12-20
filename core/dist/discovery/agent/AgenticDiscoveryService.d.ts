import type { AIProvider } from "../../ai/AIProvider.js";
import type { GeneratedQuestion } from "../../ai/QuestionGenerator.js";
import type { SupportedCheck } from "../../memory/MonitoringCondition.js";
import type { AnalyzerOutput } from "../../models/Analysis.js";
import type { DependencyIndex } from "../../dependencies/DependencyIndex.js";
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
}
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
    private investigate;
    private stepPrompt;
}
