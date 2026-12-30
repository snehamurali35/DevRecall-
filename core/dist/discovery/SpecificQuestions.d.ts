import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { MethodFacts } from "../models/Analysis.js";
import { type AddedCode } from "../semantic/DeltaFacts.js";
import type { MethodCase } from "./MethodCases.js";
import type { ProbedMethod } from "./DiscoveryService.js";
/**
 * Questions about a method DevRecall has already run on example inputs. The answer is saved as a requirement
 * and later compared with changed code, so it has to say which method, which value and which outcome.
 */
/** A changed result, a limit or two conditions at once always hold a decision. For other methods "nothing to ask" is a fair answer. */
export declare const needsQuestion: (probed: ProbedMethod) => boolean;
export declare function specificSchema(anchor: string, factIds: string[], probed: ProbedMethod, withChecks: boolean, limit: number): Record<string, unknown>;
export declare function specificPrompt(input: object, probed: ProbedMethod, limit: number, corrections: string[]): string;
export declare const VAGUE: RegExp;
/** Why a question or an answer is too general to be checked against code later; undefined when it is precise. */
export declare function unspecific(question: string, options: RawAnswer[], facts: string[], cited: string[], method: MethodFacts): string | undefined;
/** Compares "returns 0" with what the method was seen to do. Anything else is left open. */
export declare function meetsExpectation(result: string, expected: string): boolean | undefined;
/** The same detail for a review: "no longer calls appointment.setCancelled(true)". */
export declare const changeHeadline: (changes: string[]) => string | undefined;
/** A question DevRecall wrote itself, with what the model needs to know to word it better. */
export interface Draft {
    questions: {
        question: string;
        explanation: string;
        options: RawAnswer[];
        [field: string]: unknown;
    }[];
    changed: string;
    decision?: string; /** The code it is about, when that is one statement. */
    about?: string;
}
type Change = NonNullable<ProbedMethod["change"]>;
/** The change gave another result for a known input, and only the developer knows which one is meant. */
export declare function changeQuestion(anchor: string, method: MethodFacts, change: Change, probed: ProbedMethod): Draft;
/** The same for a step the change adds next to something else, or for one that is `gone`. The example shows this step, not the rest of the change. */
export declare function addedQuestion(anchor: string, method: MethodFacts, added: AddedCode, probed: ProbedMethod, index?: number, gone?: boolean): Draft;
/** The changed case the decision speaks about: for "orders of 50 or more" not one with a total of 12. */
export declare function fittingCase(probed: ProbedMethod, decision: string): number | undefined;
/** Asked whenever historical verification saw a conflict: was that decision broken by mistake, or is there a new intent? */
export declare function earlierQuestion(anchor: string, method: MethodFacts, probed: ProbedMethod, index: number, related?: string[]): Draft;
/** What picking an answer means for the current code. Computed, not the model's opinion. */
export declare function caseImpact(example: MethodCase | undefined, expected: string | undefined, earlier?: boolean): string;
export interface PlainQuestion {
    question: string;
    explanation: string;
    answers: {
        label: string;
        rule: string;
        fits: boolean;
        ifBroken: string;
    }[];
}
/** A choice the logic of a file rests on, and the other behaviors a developer could have meant. Found by reading the file, not by comparing versions. */
export interface LogicDecision {
    method: string;
    decision: string;
    detail: string;
    unclear: string;
    alternatives: string[]; /** Who gains from each of them. */
    gains?: string[]; /** Who or what brings the moment about. */
    causedBy?: string; /** The rule the code follows today, read from the code. */
    today?: string;
    look: string; /** In the words of the model: "ownership", "retry safety", or a kind nobody listed. */
    kind?: string; /** What the file is for. */
    purpose?: string; /** What is known about the cases and mechanisms, each with how it is known. */
    policies?: string[]; /** No round gave a question of the right form. */
    refused?: boolean; /** Code of other methods that belong to it. */
    around?: string[]; /** DevRecall chose this topic, and asks in these words when the model has no good question. */
    plain?: PlainQuestion; /** The same for a topic of the model. */
    fallback?: PlainQuestion; /** DevRecall chose this topic: the one situation it is about, in words. */
    situation?: string; /** It is about how the cases belong together, not about one of them. */
    together?: boolean; /** It is about how the code works, such as a check, a lock or a limit. */
    mechanism?: boolean; /** Who gets through a check: the condition that lets them. */
    way?: string; /** What the model says the code does today, and who gains from it. */
    now?: {
        behavior: string;
        gain: string;
    }; /** The choice as a question, for the list of all decisions of a change. */
    topic?: string; /** Every line of the file that belongs to it. */
    places?: string[]; /** Another decision shows in the same line; this tells them apart. */
    part?: string; /** The names by which this part of the code is known. */
    names?: string[]; /** "purpose": what the code is there for as a whole, which cases it tells apart and how they relate. "case": one of them. */
    level?: string;
}
/** What a method does of the same kind in different cases, such as a reward for each kind of report. That is what the business tells apart, computed from the code. */
export declare function casesOf(facts: readonly string[]): {
    code: string;
    when: string;
}[];
/** A call as something somebody does: photos.delete is "delete photos", gateway.send is "send with the gateway". */
export declare function workOf(calls: string): string;
/** A condition as somebody would say it: newReport.getCondition().equals("dirty") is "the condition of newReport is "dirty"". */
export declare function inWords(when: string): string;
/** A text without the marks of code, for what the developer reads. Constants such as FRIDGE_CLEANED stay: they are the names of the cases. */
export declare function everyday(text: string): string;
/** The name under which a topic is remembered. */
export declare const topicKey: (item: LogicDecision) => string;
/** The decision as an entry in the list of all decisions of a change. */
export declare const topicOf: (item: LogicDecision) => string;
/**
 * What has to be asked about a method that tells cases apart, worked out from the code: a case nobody decided, new ones first, then how the cases belong together.
 * Each topic brings a question of its own, for when the model has no good words for it.
 */
export declare function topicsOf(method: string, cases: {
    code: string;
    when: string;
}[], { added, gone, busy, decided }: {
    added: AddedCode[];
    gone: AddedCode[];
    busy: boolean;
    decided: (code: string) => boolean;
}): LogicDecision[];
/**
 * Two values that happen to be equal are no case of their own when the code only compares them. A question about that makes the developer decide about a comparison,
 * not about what the code is for. A limit with a name or a number in the code is another matter.
 */
export declare function borderline(text: string, detail: string, code?: string): boolean;
/** The parts of a file that matter: its head and the methods named. A small model cannot read a very long file at once. */
export declare function excerpt(code: string, names: string[], max: number): string;
export declare const intentSchema: (ids: string[]) => {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        evidenceIds: {
            type: string;
            minItems: number;
            maxItems: number;
            items: {
                enum: string[];
            };
        };
        answers: {
            type: string;
            minItems: number;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: {
                    fits: {
                        type: string;
                    };
                };
            };
        };
    };
};
export declare const intentPrompt: (item: LogicDecision, code: string, facts: {
    id: string;
    text: string;
}[], problem: string | undefined, decided?: string[]) => string;
export {};
