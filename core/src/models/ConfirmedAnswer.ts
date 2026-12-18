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
}
