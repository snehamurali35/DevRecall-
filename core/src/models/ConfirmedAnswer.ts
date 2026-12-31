import type { RawAnswer } from "../ai/RawResponseSchema.js";
import type { Condition } from "./Decision.js";

/** Developer confirmation of intended behavior, not approval of current code. */
export interface ConfirmedAnswer {
    label: string;
    reason: string;
    consequence: string;
    currentCodeImpact: string;
    intentConfirmed: boolean;
    dismissed?: boolean;
    condition: Condition | null;
    /** The rule as one sentence that can be read alone. Without it the question and the answer together are the rule. */
    requirement?: string;
    /** The agreed outcome of the case the question was about. */
    expected?: string;
    /** Which version of the code did what the answer says. */
    version?: "earlier" | "current";
    /** The earlier decision still holds, so nothing new is recorded. */
    keepsEarlier?: string;
    /** The earlier decision this answer replaces. */
    replaces?: string;
    /** "None of these": the question is answered, and nothing is saved. */
    nothing?: boolean;
    /** What later code is searched for. */
    check?: RawAnswer["check"];
}
