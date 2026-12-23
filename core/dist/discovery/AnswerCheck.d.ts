import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { MethodFacts } from "../models/Analysis.js";
import type { ProbedMethod } from "./DiscoveryService.js";
import type { MethodCase } from "./MethodCases.js";
/** "a.getX() = 1, name = "x"" as names and values. */
export declare const inputValues: (inputs: string) => Map<string, string>;
/** Whether the change made a difference for these inputs; undefined when the earlier version was not run on them. */
export declare const affected: (item: MethodCase | undefined) => boolean | undefined;
/** Two questions that offer the same outcomes are one decision in other words. */
export declare function sameDecision(a: {
    options: RawAnswer[];
    example: boolean;
}, b: {
    options: RawAnswer[];
    example: boolean;
}): boolean;
/** Why the question or one of its rules contradicts what the method was seen to do; undefined when nothing does. */
export declare function untrue(question: string, options: RawAnswer[], example: MethodCase | undefined, earlier: boolean, probed: ProbedMethod, method: MethodFacts, anchor: string): string | undefined;
