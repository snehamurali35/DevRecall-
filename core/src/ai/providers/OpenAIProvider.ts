import OpenAI from "openai";
import "dotenv/config";
import type { AIProvider } from "../AIProvider.js";
export class OpenAIProvider implements AIProvider {

    private readonly client: OpenAI;
    private readonly model: string;

    constructor() {

        if (!process.env.OPENAI_API_KEY) {
            throw new Error("OPENAI_API_KEY is missing");
        }

        this.client = new OpenAI({
            apiKey: process.env.OPENAI_API_KEY
        });

        this.model =
            process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
    }

    async generate(prompt: string): Promise<unknown> {

        const response = await this.client.responses.create({
            model: this.model,
            input: prompt,
            store: false,
            max_output_tokens: 3000,
            text: {
                format: {
                    type: "json_object"
                }
            }
        });

        if (response.status !== "completed") {
            throw new Error("AI response was incomplete");
        }

        if (!response.output_text) {
            throw new Error("AI returned an empty response");
        }

        return JSON.parse(response.output_text);
    }
}