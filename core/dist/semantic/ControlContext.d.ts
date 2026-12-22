/**
 * Derives control-flow context facts (guards, branches, loops, try/finally,
 * early exits) from the analyzer's `semanticShape`. This is purely
 * lexical: it says WHERE a call sits, not whether it runs.
 */
export interface ShapeNode {
    name: string;
    detail?: string;
    children: ShapeNode[];
    parent?: ShapeNode;
    index: number;
}
export declare const CONTEXT_COMPLETE = "Call context coverage: complete bounded lexical shape";
export declare const CONTEXT_PARTIAL = "Call context coverage: incomplete; do not infer missing context";
export declare function parseShape(lines: string[]): ShapeNode | undefined;
export declare function simpleName(node?: ShapeNode): string | undefined;
export declare function render(node: ShapeNode | undefined, values?: boolean): string;
/** Within a limit. When values make it too long they are left out, with a mark that still changes with them. */
export declare function renderWithin(node: ShapeNode | undefined, limit: number): string;
/** Mirrors the Java extractor: only name or explicit `this.` scopes are retained. */
export declare function callLabel(call: ShapeNode): string;
/** Bounded, deterministic context facts, one per distinct (call, context). */
export declare function controlContextFacts(shape: string[] | undefined, complete: boolean | undefined, expectedCalls?: string[]): string[];
