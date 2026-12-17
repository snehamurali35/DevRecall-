import type { RawQuestion } from "./RawResponseSchema.js";
import type { SupportedCheck } from "../memory/MonitoringCondition.js";
export type { SupportedCheck } from "../memory/MonitoringCondition.js";
export type Question = RawQuestion;
export declare class ResponseValidator {
    validate(response: unknown, supportedChecks: SupportedCheck[]): Question[];
}
