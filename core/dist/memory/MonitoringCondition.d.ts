import type { Condition } from "../models/Decision.js";
export interface SupportedCheck {
    checkId: string;
    description: string;
    valueType: string;
    operators: string[];
    requiredContext: string[];
}
/** A structurally valid candidate is not necessarily a meaningful decision. */
export declare function conditionProblem(condition: Condition, supportedChecks: SupportedCheck[]): string | undefined;
