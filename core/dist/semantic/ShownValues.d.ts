import type { MethodFacts } from "../models/Analysis.js";
/**
 * Facts show number and text values when the analyzer supplies them. Decisions saved before that hold
 * masked facts; comparing those with facts that show values would report every value as a change.
 */
export declare const VALUES_SHOWN = "Further syntax or operations may be omitted. Number and text values are shown; REDACTED_LITERAL is a hidden value.";
export declare const VALUES_HIDDEN = "Further syntax or operations may be omitted. Literal values are not inspected.";
export declare const showsValues: (method: MethodFacts) => boolean;
export declare const recordedWithValues: (facts: string[] | null | undefined) => boolean;
/** The method as an analyzer without values described it. */
export declare function withoutValues(method: MethodFacts): MethodFacts;
/** What can be compared with recorded facts: values only when both sides have them. */
export declare const comparableWith: (recorded: string[] | null | undefined, method: MethodFacts) => MethodFacts;
/** Shortens text without making two different texts equal. */
export declare function shorten(text: string, limit: number): string;
export declare const constantFact: (name: string, value: string) => string;
export declare const constantsOf: (facts: string[]) => Map<string, string>;
/** A constant is declared outside the method, so its value can change while the method stays the same. */
export declare function constantChanges(recorded: string[] | null | undefined, current: string[], sameMethod: boolean): string[];
