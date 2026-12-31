/**
 * Every saved answer can be looked up in the code again. The model words an answer and points at something the code does; everything here is read from the code,
 * so a later version either still does it, no longer does it, or has to be investigated.
 */
/** The project as numbered lines. A line is named after its file, such as PayoutJob.12. */
export interface Project {
    lines: Map<string, string>;
    indent: Map<string, number>;
    order: Map<string, string[]>;
    methods: Map<string, string[]>;
}
/** The moment an answer is about, in a form that can be found again: a state that is set, or a method that ends early. */
export type CodeEvent = {
    value: string;
    file?: undefined;
    method?: undefined;
    row?: undefined;
} | 
/** `fails`: the moment is that this call does not work. Otherwise it is that the method ends with it, or that it has run. */
{
    file: string;
    method: string;
    row: string;
    fails?: boolean;
    value?: undefined;
};
export type CodeCheck = {
    kind: "value";
    file: string; /** The line, with # in place of the value. */
    code: string;
    value: number;
    most: boolean;
}
/** Something the code does under certain conditions. `never`: the change that goes against the answer. */
 | {
    kind: "condition";
    file: string;
    name?: string;
    statement?: string;
    conditions: string[];
    never: "more" | "fewer" | "other";
}
/** `wanted`: something no call in the project does yet. `known`: lines around the moment that were looked at and do not do it. */
 | {
    kind: "after";
    event: CodeEvent;
    must: "happens" | "never";
    action?: string;
    wanted?: string;
    known?: string[];
} | {
    kind: "same";
    places: {
        file: string;
        method: string;
    }[];
    terms: string[];
};
export type CheckResult = "holds" | "broken" | "not built yet" | "unclear";
export interface Judgement {
    result: CheckResult;
    why: string; /** Lines that show it. */
    at: string[];
}
/** What is saved with a decision, so that it can be looked up later. */
export interface SavedCheck {
    checks: CodeCheck[];
    /** The lines it rested on when it was saved. */
    evidence: {
        file: string;
        code: string;
    }[];
    /** Whether the code did it at some point. Before that, a missing part is no broken promise. */
    held: boolean;
    /** Files in which it was last seen to hold. */
    files: string[];
}
export declare const isComment: (row: string) => boolean;
export declare const fileOf: (id: string) => string;
export declare const conditionOf: (row: string) => string | undefined;
export declare function projectOf(sources: {
    name: string;
    code: string;
}[]): Project;
export declare const rowOf: (id: string, { lines }: Project) => string;
/** What a line leads to: itself and the lines inside its block. */
export declare function blockOf(line: string, { indent, order }: Project): string[];
/** The line that starts the method around a line. */
export declare function methodOf(line: string, project: Project): string | undefined;
export declare const methodName: (line: string, project: Project) => string | undefined;
/** The conditions a line stands under: the blocks around it, and the earlier exits it got past. */
export declare function guards(line: string, project: Project): string[];
/** What the project can do: the calls it makes and its own methods. An answer may only be about one of these, or about something new. */
export declare function actionsOf(ids: string[], project: Project): string[];
/** Two names for the same thing: one of the methods calls the other. */
export declare const sameAction: (a: string, b: string, project: Project) => boolean;
export declare const momentOf: (event: CodeEvent) => string;
export declare function eventOf(line: string, project: Project, fails?: boolean): {
    event: CodeEvent;
    line: string;
    says: string;
} | undefined;
/** The lines that run after the moment. `unclear`: near it, but the code does not show that they run in this case. */
export declare function afterwards(event: CodeEvent, project: Project): {
    sure: string[];
    unclear: string[];
    noticed: string[];
};
/** Who could take care of what happens at a line: a state is looked for by its value, a refusal or a result at the callers. */
export declare function follow(line: string, project: Project, event?: CodeEvent): {
    found: string[];
    notes: string[];
};
/** The single conditions that all have to be true. !(a || b) is the same as !a and !b. */
export declare const single: (condition: string) => string[];
/** The line that gives a number its name, such as MAX_ATTEMPTS = 3, in this file or in the named one. */
export declare function constantLine(name: string, file: string, project: Project): string | undefined;
export declare const constantsIn: (condition: string, file: string, project: Project) => {
    name: string;
    line: string;
}[];
/** What a higher number means: which statement then happens in more or fewer cases. Read from the comparison the number is used in. */
export declare function effectOf(line: string, project: Project): {
    statement: string;
    higher: "more" | "fewer";
} | undefined;
/** Whether a condition lets more or fewer cases through than the saved one. Undefined when reading alone does not tell. */
export declare function compare(old: string[], now: string[]): "same" | "more" | "fewer" | undefined;
/** What a method decides by: the data it looks at in its conditions. */
export declare function termsOf(file: string, method: string, project: Project): string[] | undefined;
export declare const valueIn: (row: string) => string | undefined;
export declare const valueCheck: (line: string, value: string, most: boolean, project: Project) => CodeCheck;
/** What a condition decides about. When it only stops somebody, that is what comes after it for all others. */
export declare function guarded(line: string, project: Project): string | undefined;
export declare function conditionCheck(line: string, project: Project, never: "more" | "fewer" | "other"): CodeCheck | undefined;
/** Looks a saved check up in the code. `held`: the code did it before. */
export declare function judge(checks: CodeCheck[], project: Project, held: boolean): Judgement;
