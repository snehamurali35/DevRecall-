import path from "node:path";

import { AnalyzerClient } from
    "./analyzer/AnalyzerClient.js";

import { KnowledgeLoader } from
    "./knowledge/KnowledgeLoader.js";

import { AIProviderFactory } from "./ai/AIProviderFactory.js";

import { QuestionGenerator } from
    "./ai/QuestionGenerator.js";

async function main() {

    const repositoryRoot = path.resolve("..");

    const projectRoot = path.join(
        repositoryRoot,
        "examples",
        "demo-service"
    );

    const filePath = path.join(
        projectRoot,
        "src/main/java/com/example/demoservice/RateLimiter.java"
    );

    const analyzer = new AnalyzerClient(
        path.join(repositoryRoot, "analyzer")
    );

    const knowledgeLoader = new KnowledgeLoader(
        path.join(repositoryRoot, "knowledge")
    );

    console.log("Analyzing source code...");

    const analyzerOutput = await analyzer.analyze(
        filePath,
        projectRoot
    );

    console.log(
        `Detected ${analyzerOutput.analysis.detections.length} patterns`
    );

    if (!process.argv.includes("--allow-ai")) {
        console.log(
            "AI disabled. Use --allow-ai to send code " +
            "to your configured AI provider."
        );
        return;
    }

    const aiService = AIProviderFactory.create();
    const questionGenerator = new QuestionGenerator(
        aiService,
        knowledgeLoader
    );

    console.log("Generating engineering questions...");

    const results = await questionGenerator.generate(
        analyzerOutput, projectRoot
    );

    if (results.length === 0) {
        console.log("No new engineering questions.");
        return;
    }

    for (const [index, result] of results.entries()) {

        const { detection, question } = result;

        console.log("\n--------------------------------");

        console.log(`Question ${index + 1}`);

        console.log(`File: ${detection.filePath}`);
        console.log(`Symbol: ${detection.symbol}`);
        console.log(`Category: ${question.category}`);

        console.log(`\n${question.question}`);
        console.log(`\nWhy it matters: ${question.explanation}`);

        console.log("\nOptions:");

        question.options.forEach((option, i) => {

            console.log(`${i + 1}. ${option.label}`);
        
            console.log(`   Reason: ${option.reason}`);
        
            console.log(`   Consequence: ${option.consequence}`);
            console.log(`   AI assessment (not verified): ${option.currentCodeImpact}`);
        

        
            if (option.proposedCondition) {
                console.log(
                    "   Suggested condition:",
                    JSON.stringify(option.proposedCondition)
                );
            }
        });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});