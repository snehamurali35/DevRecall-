import type { AIProvider } from "./AIProvider.js";
import { OpenAIProvider } from "./providers/OpenAIProvider.js";
import { GeminiProvider } from "./providers/GeminiProvider.js";
import { OllamaProvider } from "./providers/OllamaProvider.js";
import "dotenv/config";

export class AIProviderFactory {

    /** Open-ended discovery is opt-in and only uses the pinned loopback Ollama endpoint. */
    static createLocalDiscovery(): AIProvider | undefined {
        return process.env.AI_PROVIDER?.toLowerCase() === "ollama"
            ? new OllamaProvider() : undefined;
    }

    static create(): AIProvider {

        const provider = process.env.AI_PROVIDER ?? "gemini";

        switch (provider.toLowerCase()) {

            case "openai":
                return new OpenAIProvider();

            case "gemini":
                return new GeminiProvider();
            case "ollama":
                return new OllamaProvider();

            default:
                throw new Error(
                    `Unsupported AI provider: ${provider}`
                );
        }
    }
}