import { type DependencyIndex } from "../dependencies/DependencyIndex.js";
import type { Decision } from "../models/Decision.js";
export interface BackfillResult {
    decisions: Decision[];
    filled: string[];
    changed: string[];
}
/**
 * Decisions saved before values were recorded can get them from today's code, but only where the
 * method is byte for byte the one that was confirmed. A changed method may already hold a new value,
 * and recording that as the old one would hide exactly what a review must find.
 */
export declare function addRecordedValues(decisions: Decision[], index: DependencyIndex): BackfillResult;
