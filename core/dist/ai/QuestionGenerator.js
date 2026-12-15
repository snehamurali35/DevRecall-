import { PromptBuilder } from "./PromptBuilder.js";
import { ResponseValidator } from "./ResponseValidator.js";
export class QuestionGenerator {
    aiService;
    knowledgeLoader;
    promptBuilder = new PromptBuilder();
    validator = new ResponseValidator();
    constructor(aiService, knowledgeLoader) {
        this.aiService = aiService;
        this.knowledgeLoader = knowledgeLoader;
    }
    async generate(analyzerOutput) {
        const results = [];
        const supportedChecks = await this.knowledgeLoader.getSupportedChecks();
        for (const detection of analyzerOutput.analysis.detections) {
            const knowledge = await this.knowledgeLoader.getPatternKnowledge(detection.patternId);
            if (knowledge.length === 0) {
                continue;
            }
            const prompt = this.promptBuilder.build(detection, analyzerOutput, knowledge, supportedChecks);
            const response = await this.aiService.generate(prompt);
            console.log("\nRaw AI response:");
            console.log(JSON.stringify(response, null, 2));
            const questions = this.validator.validate(response, supportedChecks);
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
