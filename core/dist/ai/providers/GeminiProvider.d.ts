import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";
export declare class GeminiProvider implements AIProvider {
    private readonly client;
    private readonly model;
    constructor();
    generate(prompt: string): Promise<unknown>;
}
