import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";
/** An answer that broke off, with the parts that were finished. */
export declare class AnswerCutOff extends Error {
    readonly partial: unknown;
    constructor(message: string, partial: unknown);
}
/** The finished entries of a JSON text that ends in the middle. Nothing that is only half there is returned. */
export declare function finishedParts(text: string): unknown;
export declare class OllamaProvider implements AIProvider {
    private readonly model;
    private readonly numCtx;
    constructor();
    generate(prompt: string, responseFormat?: Record<string, unknown>): Promise<unknown>;
}
