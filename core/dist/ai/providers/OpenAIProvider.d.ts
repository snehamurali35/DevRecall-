import "dotenv/config";
import type { AIProvider } from "../AIProvider.js";
export declare class OpenAIProvider implements AIProvider {
    private readonly client;
    private readonly model;
    constructor();
    generate(prompt: string): Promise<unknown>;
}
