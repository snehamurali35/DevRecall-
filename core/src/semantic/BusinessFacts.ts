import type { MethodFacts, DataAccess } from "../models/Analysis.js";

export const BUSINESS_COMPLETE = "Business fact coverage: complete bounded lexical extraction";
export const BUSINESS_PARTIAL = "Business fact coverage: partial; missing facts are not absence";
/** A line that is cut off here looks removed to the model, so this has to hold a whole ordinary method. */
const MAX_FACTS = 60;
export const validDataKey = (key: string) => /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*#[A-Za-z_$][\w$]*$/.test(key) && key.length <= 121;
export const dataKeysOf = (method: MethodFacts) => [...new Set((method.dataAccesses ?? []).map(a=>a.key).filter(validDataKey))];
export const dataAccessFact = (a: DataAccess) => "Data access: " + a.mode + " " + a.key + " (" + a.kind + ") · " + (a.contextWithValues ?? a.context);
export function dataKeyFromFact(text: string): string | undefined {
    const key = /^(?:Related (?:data|caller|callee|method|reference) \S+: )?Data access: (?:READ|WRITE|READ_WRITE) (\S+) \(/.exec(text)?.[1];
    return key && validDataKey(key) ? key : undefined;
}
export function businessFacts(method: MethodFacts): string[] {
    if (!method.dataAccesses && !method.behaviorFacts) return [];
    const accesses = method.dataAccesses ?? [], behavior = method.behaviorWithValues ?? method.behaviorFacts ?? [];
    return [
        ...accesses.slice(0,MAX_FACTS).map(dataAccessFact),
        ...behavior.slice(0,MAX_FACTS).map(f=>"Business: "+f),
        method.businessFactsComplete && method.dataAccessComplete && accesses.length <= MAX_FACTS && behavior.length <= MAX_FACTS ? BUSINESS_COMPLETE : BUSINESS_PARTIAL
    ];
}
/** Focused counts remain precise when the ordinary presentation budget omitted this property. */
export function dataFacts(method: MethodFacts, key: string): string[] {
    const matches = (method.dataAccesses ?? []).filter(a=>a.key === key);
    const reads = matches.filter(a=>a.mode !== "WRITE").length;
    const writes = matches.filter(a=>a.mode !== "READ").length;
    return [
        ...(method.dataAccessComplete ? ["Data access counts: "+key+" reads="+reads+" writes="+writes] : []),
        ...matches.slice(0,12).map(dataAccessFact),
        ...businessFacts(method)
    ];
}
