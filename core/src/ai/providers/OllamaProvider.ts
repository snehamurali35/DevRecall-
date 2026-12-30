import type { AIProvider } from "../AIProvider.js";
import "dotenv/config";
import { z } from "zod";
import { RawResponseSchema } from "../RawResponseSchema.js";
/** An answer that broke off, with the parts that were finished. */
export class AnswerCutOff extends Error {
    constructor(message: string, readonly partial: unknown) { super(message); }
}

/** The finished entries of a JSON text that ends in the middle. Nothing that is only half there is returned. */
export function finishedParts(text: string): unknown {
    const open: string[] = [];
    let quoted = false, end = 0, closing = "";
    for (let at = 0; at < text.length; at++) {
        const char = text[at]!;
        if (quoted) { if (char === "\\") at++; else if (char === '"') quoted = false; continue; }
        if (char === '"') quoted = true;
        else if (char === "{" || char === "[") open.push(char);
        else if (char === "}" || char === "]") open.pop();
        // An entry of a list at the top, or a value next to it.
        if ((char === "}" || char === "]") && (open.length === 1 || open.length === 2 && open[1] === "[")) { end = at + 1; closing = open.length === 2 ? "]}" : "}"; }
        else if (char === "," && open.length === 1) { end = at; closing = "}"; }
    }
    try { return end ? JSON.parse(text.slice(0, end) + closing) : undefined; } catch { return undefined; }
}

/** A text without an end: a small model sometimes repeats itself until nothing is left of its answer. */
const ENDLESS = 1500;
/** Reading a long prompt and loading the model both happen before the first word. */
const SILENCE = 180000;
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
        const explains = Boolean((responseFormat?.properties as Record<string,unknown> | undefined)?.open);
        const outputBudget = discovery?.maxItems ? Math.min(4096,Math.max(2048,discovery.maxItems*700))
            // Explaining a whole file is the longest answer: every case, how the code works, and the open choices.
            : explains ? 3072 : 2048;
        if (prompt.length / 3 + outputBudget > this.numCtx) {
            console.warn("DevRecall: By a rough estimate the prompt fits only if the answer is not of maximum length. It usually is much shorter; " +
                "a warning follows if the prompt was really truncated.");
        }
        // A long answer on a slow computer is fine; only silence means that something is stuck.
        const silence = new AbortController();
        let timer: NodeJS.Timeout | undefined;
        const heard = () => {
            clearTimeout(timer);
            timer = setTimeout(() => silence.abort(new Error(`Ollama sent nothing for ${SILENCE / 1000} seconds`)), SILENCE);
        };
        heard();
        try {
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
                        stream: true,
                        format: responseFormat ?? z.toJSONSchema(RawResponseSchema),
                        options: {
                            temperature: 0.1,
                            num_ctx: this.numCtx,
                            num_predict: outputBudget
                        }
                    }),
                    signal: silence.signal
                }
            );

            if (!response.ok) {
                throw new Error(
                    `Ollama error: ${response.status} ${await response.text()}`
                );
            }

            // Ollama sends one JSON object per line: a piece of the answer each, and the counts with the last one.
            let content = "", rest = "", data: { error?: string; done?: boolean; done_reason?: string; prompt_eval_count?: number; message?: { content?: string } } = {};
            const read = (row: string) => {
                if (!row.trim()) return;
                data = JSON.parse(row);
                if (data.error) throw new Error(`Ollama error: ${data.error}`);
                content += data.message?.content ?? "";
                if (explains && content.length - content.lastIndexOf('"') > ENDLESS) throw new AnswerCutOff("The answer went on without an end", finishedParts(content));
            };
            const decoder = new TextDecoder();
            for await (const chunk of response.body ?? []) {
                heard();
                const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
                rest = lines.pop()!;
                lines.forEach(read);
            }
            read(rest + decoder.decode());
            if (!data.done) throw new Error("Ollama stopped in the middle of its answer");

            console.log(
                `Ollama responded in ${(Date.now() - start) / 1000}s`
            );

            if (typeof data.prompt_eval_count === "number" && data.prompt_eval_count >= this.numCtx - 16) {
                console.warn(`Ollama evaluated ${data.prompt_eval_count} prompt tokens against a ${this.numCtx}-token ` +
                    "context window; the prompt was probably truncated. Raise OLLAMA_NUM_CTX.");
            }

            if (!content) {
                throw new Error("Ollama returned an empty response");
            }
            if (data.done_reason === "length") throw new AnswerCutOff(`The answer was longer than ${outputBudget} tokens and was cut off`, finishedParts(content));

            return JSON.parse(content);
        } finally {
            clearTimeout(timer);
        }
    }
}