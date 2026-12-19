export declare const CONTEXT_COMPLETE = "Call context coverage: complete bounded lexical shape";
export declare const CONTEXT_PARTIAL = "Call context coverage: incomplete; do not infer missing context";
/** Bounded, deterministic context facts, one per distinct (call, context). */
export declare function controlContextFacts(shape: string[] | undefined, complete: boolean | undefined, expectedCalls?: string[]): string[];
