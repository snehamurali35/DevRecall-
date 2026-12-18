import type { AIProvider } from "./AIProvider.js";
import "dotenv/config";
export declare class AIProviderFactory {
    /** Open-ended discovery is opt-in and only uses the pinned loopback Ollama endpoint. */
    static createLocalDiscovery(): AIProvider | undefined;
    static create(): AIProvider;
}
