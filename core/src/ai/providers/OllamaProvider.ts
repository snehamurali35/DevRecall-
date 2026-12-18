import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";
import { z } from "zod";
import { RawResponseSchema } from "../RawResponseSchema.js";
export class OllamaProvider implements AIProvider {

    private readonly model: string;

    constructor() {
        this.model =
            process.env.OLLAMA_MODEL ?? "llama3.1:8b";
    }

    async generate(prompt: string, responseFormat?: Record<string, unknown>): Promise<unknown> {

        console.log(`Using Ollama model: ${this.model}`);
        console.log(`Prompt size: ${prompt.length} characters`);
        console.log("Generating response locally...");

        const start = Date.now();

        const response = await fetch(
            "http://127.0.0.1:11434/api/chat",
            {
                method: "POST",
                redirect: "error",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    model: this.model,
                    messages: [
                        {
                            role: "user",
                            content: prompt
                        }
                    ],
                    stream: false,
                    format: responseFormat ?? z.toJSONSchema(RawResponseSchema),
                    options: {
                        temperature: 0.1,
                        num_ctx: 8192,
                        num_predict: 2048
                    }
                }),
                signal: AbortSignal.timeout(180000)
            }
        );

        if (!response.ok) {
            throw new Error(
                `Ollama error: ${response.status} ${await response.text()}`
            );
        }

        const data = await response.json();

        console.log(
            `Ollama responded in ${(Date.now() - start) / 1000}s`
        );

        if (!data.message?.content) {
            throw new Error("Ollama returned an empty response");
        }

        return JSON.parse(data.message.content);
    }
}