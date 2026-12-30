import type { MethodFacts, SourceFacts } from "../models/Analysis.js";
import type { DependencyIndex } from "../dependencies/DependencyIndex.js";
import { type LogicDecision } from "./SpecificQuestions.js";
/** Values that belong to a method but stand outside it: how large a pool is, how many may run at once, which key of the settings is read. */
export declare function settingsOf(code: string | null | undefined, method: MethodFacts): string[];
/** Adds the settings to every method. They change what it does although its own text stays the same. */
export declare function withSettings(source: SourceFacts): SourceFacts;
/** One part of the code that something else depends on, read from its structure. */
export interface Mechanism {
    kind: "guard" | "around" | "failure" | "annotation" | "setting";
    code: string; /** What is only reached through it. */
    covers: string; /** What the structure shows, in a sentence. */
    text: string;
    names: string[]; /** What a variable in the code stands for. */
    meaning?: string;
}
/** Checks before a step, blocks around it, annotations and settings. There is no list of topics: this only says how parts of the code hang together. */
export declare function mechanismsOf(method: MethodFacts, code: string | null | undefined): Mechanism[];
/**
 * The places in a method that may hold a decision, each in one line, for the model to go through: a check stops somebody, but it also lets somebody through, and a step that
 * fails without anybody dealing with it is a choice as well.
 */
export declare function partsOf(method: MethodFacts, code: string | null | undefined, cases?: {
    code: string;
    when: string;
}[]): {
    text: string;
    code: string;
    way?: string; /** What the code does today, where the line alone does not say it. */
    rule?: string;
}[];
/** The conditions under which a check lets somebody through: each side of an "or", and the other states this file knows. */
export declare function waysThrough({ kind, code, meaning }: Mechanism, file: string): string[];
/** Every line of the file that belongs to a decision: where it shows, and where the values it works with are set or used. */
export declare function placesOf(code: string, item: LogicDecision): string[];
/** What other code does with the result, what it calls, and what the constants stand for. A name alone tells the model nothing. */
export declare function surroundings(index: DependencyIndex, file: string, code: string, methods: MethodFacts[]): {
    usedBy: string[];
    calls: string[];
    values: string[];
};
/** The part of a README that says what the project is. Instructions further down are left out. */
export declare const projectSummary: (readme: string) => string;
/** For a second try, when the first answer was no use: only what is needed to ask. */
export declare const openOnlySchema: (methods: string[], max: number) => {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        open: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: object;
            };
        };
    };
};
export declare const explainSchema: (methods: string[], max: number, parts?: string[]) => {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        cases: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: object;
            };
        };
        mechanisms: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: object;
            };
        };
        parts?: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: object;
            };
            minItems: number;
        } | undefined;
        open: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: object;
            };
        };
    };
};
export declare const explainPrompt: (code: string, input: object, max: number) => string;
/** What the model said, as far as the code bears it out. Every line says how it is known. */
export interface Understanding {
    purpose: string;
    known: string[];
    mechanisms: (Mechanism & {
        method: string;
        what: string;
        protects: string;
        without: string;
    })[];
    open: LogicDecision[]; /** The choice the model saw in a part, by the name of the part. */
    choices: Map<string, string>;
    dropped: string[];
}
/** Why a statement cannot be true for the code: a value or name that is nowhere, or steps in another order. */
export declare function contradicted(statement: string, code: string): string | undefined;
export declare function understood(reply: unknown, { code, around, cases, mechanisms, own }: {
    code: string;
    around: string;
    cases: {
        method: string;
        code: string;
        when: string;
    }[];
    mechanisms: {
        method: string;
        mechanism: Mechanism;
    }[]; /** The text of a method, for the order of its steps. */
    own: (method: string) => string;
}): Understanding;
/**
 * A mechanism as something to ask about: when its value changed (`was`), or when the model named no choice for a method that was just written. A lock is not among
 * them: without it the result is wrong, and nobody wants that. The question asks for the rule in everyday words; what is saved names the code. `way`: who gets through a check.
 */
export declare function mechanismTopic(method: string, mechanism: Mechanism, reading?: {
    what: string;
    protects: string;
    without: string;
}, was?: string, way?: string): LogicDecision;
