import type { AIProvider } from "./AIProvider.js";
import { PromptBuilder } from "./PromptBuilder.js";
import { ResponseValidator } from "./ResponseValidator.js";
import type {
    Question,
    SupportedCheck
} from "./ResponseValidator.js";

import { KnowledgeLoader } from
    "../knowledge/KnowledgeLoader.js";

import type {
    AnalyzerOutput,
    Detection
} from "../models/Analysis.js";

export interface GeneratedQuestion {
    detection: Detection;
    question: Question;
}

export class QuestionGenerator {

    private readonly promptBuilder = new PromptBuilder();
    private readonly validator = new ResponseValidator();

    constructor(
        private readonly aiService: AIProvider,
        private readonly knowledgeLoader: KnowledgeLoader
    ) {}

    async generate(
        analyzerOutput: AnalyzerOutput
    ): Promise<GeneratedQuestion[]> {

        const results: GeneratedQuestion[] = [];

        const supportedChecks: SupportedCheck[] =
            await this.knowledgeLoader.getSupportedChecks();

        for (const detection of
            analyzerOutput.analysis.detections) {

            const knowledge =
                await this.knowledgeLoader.getPatternKnowledge(
                    detection.patternId
                );

            if (knowledge.length === 0) {
                continue;
            }

            const prompt = this.promptBuilder.build(
                detection,
                analyzerOutput,
                knowledge,
                supportedChecks
            );

            const response =
                await this.aiService.generate(prompt);
            console.log("\nRaw AI response:");
            console.log(JSON.stringify(response, null, 2));
            const questions =
                this.validator.validate(
                    response,
                    supportedChecks
                );

            for (const question of questions) {

                results.push({
                    detection,
                    question
                });

                if (results.length === 3) {
                    return results;
                }
            }
        }

        return results;
    }
}