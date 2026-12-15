import type { AIProvider } from "./AIProvider.js";
import { OpenAIProvider } from "./providers/OpenAIProvider.js";
import { GeminiProvider } from "./providers/GeminiProvider.js";
import { OllamaProvider } from "./providers/OllamaProvider.js";
import "dotenv/config";

export class AIProviderFactory {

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