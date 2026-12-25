import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";
import { z } from "zod";
import { RawResponseSchema } from "../RawResponseSchema.js";
export class OllamaProvider implements AIProvider {

    private readonly model: string;
    private readonly numCtx: number;

    constructor() {
        this.model =
            process.env.OLLAMA_MODEL ?? "llama3.1:8b";
        const configured = Number(process.env.OLLAMA_NUM_CTX);
        this.numCtx = Number.isInteger(configured) && configured >= 2048 ? configured : 8192;
    }

    async generate(prompt: string, responseFormat?: Record<string, unknown>): Promise<unknown> {

        console.log(`Using Ollama model: ${this.model}`);
        console.log(`Prompt size: ${prompt.length} characters`);
        // Rough bound (about 3 characters per token for code-heavy JSON). Ollama truncates silently.
        if (prompt.length / 3 > this.numCtx) {
            console.warn(`Prompt may exceed the ${this.numCtx}-token context window and be truncated. ` +
                "Raise OLLAMA_NUM_CTX or reduce the evidence.");
        }
        console.log("Generating response locally...");

        const start = Date.now();

        const discovery = (responseFormat?.properties as Record<string,unknown> | undefined)?.questions as {maxItems?:number} | undefined;
        const outputBudget = discovery?.maxItems ? Math.min(4096,Math.max(2048,discovery.maxItems*700)) : 2048;
        if (prompt.length / 3 + outputBudget > this.numCtx) {
            console.warn("DevRecall: By a rough estimate the prompt fits only if the answer is not of maximum length. It usually is much shorter; " +
                "a warning follows if the prompt was really truncated.");
        }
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
                        num_ctx: this.numCtx,
                        num_predict: outputBudget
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

        if (typeof data.prompt_eval_count === "number" && data.prompt_eval_count >= this.numCtx - 16) {
            console.warn(`Ollama evaluated ${data.prompt_eval_count} prompt tokens against a ${this.numCtx}-token ` +
                "context window; the prompt was probably truncated. Raise OLLAMA_NUM_CTX.");
        }

        if (!data.message?.content) {
            throw new Error("Ollama returned an empty response");
        }

        return JSON.parse(data.message.content);
    }
}