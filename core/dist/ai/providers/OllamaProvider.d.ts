import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";
export declare class OllamaProvider implements AIProvider {
    private readonly model;
    constructor();
    generate(prompt: string, responseFormat?: Record<string, unknown>): Promise<unknown>;
}
