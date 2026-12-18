import type { Condition } from "../models/Decision.js";
export interface SupportedCheck {
    checkId: string;
    description: string;
    valueType: string;
    operators: string[];
    requiredContext: string[];
    targetKind?: "method";
    allowedAnnotations?: string[];
    configurationFiles?: string[];
}
export declare function describeCondition(condition: Condition): string;
/** Validate only registered, executable checks; never run AI-generated logic. */
export declare function conditionProblem(condition: Condition, supportedChecks: SupportedCheck[]): string | undefined;
