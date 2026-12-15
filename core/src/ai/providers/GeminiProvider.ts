import { GoogleGenAI } from "@google/genai";
import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";

export class GeminiProvider implements AIProvider {

    private readonly client: GoogleGenAI;
    private readonly model: string;

    constructor() {

        const apiKey = process.env.GEMINI_API_KEY;

        if (!apiKey) {
            throw new Error("GEMINI_API_KEY is missing");
        }

        this.client = new GoogleGenAI({
            apiKey
        });

        this.model =
            process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
    }

    async generate(prompt: string): Promise<unknown> {

        const maxAttempts = 3;
    
        console.log(`Using Gemini model: ${this.model}`);
        console.log(`Prompt size: ${prompt.length} characters`);
    
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
    
            try {
                console.log(
                    `Sending request to Gemini (attempt ${attempt + 1})...`
                );
    
                const start = Date.now();
    
                const response =
                    await this.client.models.generateContent({
                        model: this.model,
                        contents: prompt,
                        config: {
                            responseMimeType: "application/json",
                            maxOutputTokens: 4096,
                            httpOptions: {
                                timeout: 120000
                            }
                        }
                    });
    
                console.log(
                    `Gemini responded in ${(Date.now() - start) / 1000}s`
                );
    
                if (!response.text) {
                    throw new Error("Empty Gemini response");
                }
    
                return JSON.parse(response.text);
    
            } catch (error) {
    
                const status =
                    (error as { status?: number }).status;
    
                const retryable =
                    status === 502 ||
                    status === 503 ||
                    status === 504;
    
                if (!retryable || attempt === maxAttempts - 1) {
                    throw error;
                }
    
                const delay = 2000 * Math.pow(2, attempt);
    
                console.log(
                    `Gemini returned ${status}. Retrying in ${delay / 1000}s...`
                );
    
                await new Promise(resolve =>
                    setTimeout(resolve, delay)
                );
            }
        }
    
        throw new Error("Gemini generation failed");
    }
}