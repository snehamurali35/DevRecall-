import type { MethodFacts, DataAccess } from "../models/Analysis.js";
export declare const BUSINESS_COMPLETE = "Business fact coverage: complete bounded lexical extraction";
export declare const BUSINESS_PARTIAL = "Business fact coverage: partial; missing facts are not absence";
export declare const validDataKey: (key: string) => boolean;
export declare const dataKeysOf: (method: MethodFacts) => string[];
export declare const dataAccessFact: (a: DataAccess) => string;
export declare function dataKeyFromFact(text: string): string | undefined;
export declare function businessFacts(method: MethodFacts): string[];
/** Focused counts remain precise when the ordinary presentation budget omitted this property. */
export declare function dataFacts(method: MethodFacts, key: string): string[];
