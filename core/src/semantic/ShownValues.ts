import { createHash } from "node:crypto";
import type { MethodFacts } from "../models/Analysis.js";

/**
 * Facts show number and text values when the analyzer supplies them. Decisions saved before that hold
 * masked facts; comparing those with facts that show values would report every value as a change.
 */
export const VALUES_SHOWN = "Further syntax or operations may be omitted. Number and text values are shown; REDACTED_LITERAL is a hidden value.";
export const VALUES_HIDDEN = "Further syntax or operations may be omitted. Literal values are not inspected.";

export const showsValues = (method: MethodFacts) => method.behaviorWithValues !== undefined;
export const recordedWithValues = (facts: string[] | null | undefined) => Boolean(facts?.includes(VALUES_SHOWN));

const VALUE_LINE = /^(\s*(?:Integer|Long|Double|String|Char|TextBlock)LiteralExpr): .*$/;

/** The method as an analyzer without values described it. */
export function withoutValues(method: MethodFacts): MethodFacts {
    const { behaviorWithValues: _behavior, constants: _constants, annotationValues: _annotations, settings: _settings, ...rest } = method;
    return { ...rest,
        ...(rest.semanticShape ? { semanticShape: rest.semanticShape.map(line => line.replace(VALUE_LINE, "$1")) } : {}),
        ...(rest.dataAccesses ? { dataAccesses: rest.dataAccesses.map(({ contextWithValues: _context, ...access }) => access) } : {}) };
}

/** What can be compared with recorded facts: values only when both sides have them. */
export const comparableWith = (recorded: string[] | null | undefined, method: MethodFacts) =>
    Array.isArray(recorded) && !recordedWithValues(recorded) ? withoutValues(method) : method;

/** Shortens text without making two different texts equal. */
export function shorten(text: string, limit: number): string {
    return text.length <= limit ? text : text.slice(0, limit - 8) + "…#" + createHash("sha256").update(text).digest("hex").slice(0, 6);
}

const CONSTANT = /^Constant used: ([\w$.]+) = (.+)$/;
export const constantFact = (name: string, value: string) => `Constant used: ${name} = ${value}`;
export const constantsOf = (facts: string[]) => new Map(facts.flatMap(text => {
    const m = CONSTANT.exec(text);
    return m ? [[m[1], m[2]] as const] : [];
}));

/** A constant is declared outside the method, so its value can change while the method stays the same. */
export function constantChanges(recorded: string[] | null | undefined, current: string[], sameMethod: boolean): string[] {
    if (!recordedWithValues(recorded) || !recordedWithValues(current)) return [];
    const now = constantsOf(current);
    return [...constantsOf(recorded!)].flatMap(([name, was]) => {
        const is = now.get(name);
        if (is === was || (is === undefined && !sameMethod)) return [];
        return [`Constant changed: ${name} was ${was} in the recorded version, ${is === undefined ? "and has no fixed value" : "now " + is} in the current version`];
    });
}
