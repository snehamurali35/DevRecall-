
import path from "node:path";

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
    discoveryOrigin?: "catalog" | "ai-discovered";
}

export class QuestionGenerator {

    private readonly promptBuilder = new PromptBuilder();
    private readonly validator = new ResponseValidator();

    constructor(
        private readonly aiService: AIProvider,
        private readonly knowledgeLoader: KnowledgeLoader
    ) {}

    private isReviewed(
        detection: Detection,
        considerationId: string,
        analyzerOutput: AnalyzerOutput,
        projectRoot: string
    ): boolean {

        return analyzerOutput.memory.decisions.some(decision =>

            decision.status === "accepted" &&

            decision.considerationId === considerationId &&

            decision.source.symbol === detection.symbol &&

            decision.source.patternId === detection.patternId &&

            path.resolve(projectRoot, decision.source.file) ===
                path.resolve(projectRoot, detection.filePath)
        );
    }

    async generate(
        analyzerOutput: AnalyzerOutput,
        projectRoot: string,
        limit = 3
    ): Promise<GeneratedQuestion[]> {

        const results: GeneratedQuestion[] = [];
        if (limit <= 0) return results;

        const supportedChecks: SupportedCheck[] =
            await this.knowledgeLoader.getSupportedChecks();

        for (const detection of
            analyzerOutput.analysis.detections) {

            const knowledge =
                await this.knowledgeLoader.getPatternKnowledge(
                    detection.patternId
                );

            // Remove previously confirmed considerations.
            const pendingKnowledge = knowledge.map(pattern => ({
                ...pattern,

                considerations: pattern.considerations.filter(
                    consideration => !this.isReviewed(
                        detection,
                        consideration.id,
                        analyzerOutput,
                        projectRoot
                    )
                )

            })).filter(
                pattern => pattern.considerations.length > 0
            );

            // No unanswered concerns for this detection.
            if (pendingKnowledge.length === 0) {
                continue;
            }

            const pendingIds = new Set(
                pendingKnowledge.flatMap(pattern =>
                    pattern.considerations.map(
                        consideration => consideration.id
                    )
                )
            );

            // A field detection cannot be used as a method annotation target.
            const isMethod = analyzerOutput.analysis.sourceFacts?.methods.some(
                method => method.symbol === detection.symbol
            ) ?? false;
            const applicableChecks = supportedChecks.filter(check =>
                check.targetKind !== "method" || isMethod
            );

            const prompt = this.promptBuilder.build(
                detection,
                analyzerOutput,
                pendingKnowledge,
                applicableChecks
            );

            const response =
                await this.aiService.generate(prompt);

            console.log("Raw AI response:");
            console.log(JSON.stringify(response, null, 2));

            const questions = this.validator.validate(
                response,
                applicableChecks
            );

            for (const question of questions) {

                // Do not trust AI to avoid repeated questions.
                if (!pendingIds.has(question.considerationId)) {
                    continue;
                }

                // Allow only one question per consideration
                // during this review of the detection.
                pendingIds.delete(question.considerationId);

                results.push({
                    detection,
                    discoveryOrigin: "catalog",
                    question: {
                        ...question,
                        category: detection.category
                    }
                });

                if (results.length >= limit) {
                    return results;
                }
            }
        }

        return results;
    }
}
