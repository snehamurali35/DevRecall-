import * as vscode from "vscode";

import type {
    AnalyzerOutput,
    GeneratedQuestion
} from "core" with { "resolution-mode": "import" };
import * as path from "node:path";
export class AutomaticQuestionService {

    private readonly lastEvidence =
        new Map<string, string>();

    private readonly pendingQuestions =
        new Map<string, GeneratedQuestion[]>();

    constructor(
        private readonly knowledgePath: string
    ) {}

    async process(
        result: AnalyzerOutput,
        projectRoot: string,
        sourceFile: string
    ): Promise<void> {

        // Initially restrict background AI to local Ollama.
        if (process.env.AI_PROVIDER?.toLowerCase() !== "ollama") {
            return;
        }

        if (result.analysis.detections.length === 0) {
            this.pendingQuestions.delete(sourceFile);
            this.lastEvidence.delete(sourceFile);
            return;
        }

        const signature = JSON.stringify(
            result.analysis.detections.map(detection => ({
                symbol: detection.symbol,
                patternId: detection.patternId,
                evidence: detection.evidence
            }))
        );

        // Do not repeatedly generate questions for identical evidence.
        if (this.lastEvidence.get(sourceFile) === signature) {
            return;
        }

        // Discard questions generated for the old implementation.
        this.pendingQuestions.delete(sourceFile);

        const {
            KnowledgeLoader,
            AIProviderFactory,
            QuestionGenerator
        } = await import("core");

        const loader =
            new KnowledgeLoader(this.knowledgePath);

        const provider =
            AIProviderFactory.create();

        const generator =
            new QuestionGenerator(provider, loader);

        const questions = await generator.generate(
            result,
            projectRoot
        );

        this.lastEvidence.set(sourceFile, signature);

        if (questions.length === 0) {
            return;
        }

        this.pendingQuestions.set(sourceFile, questions);

        console.log(
            "DevRecall automatically generated questions:",
            JSON.stringify(questions, null, 2)
        );

        void Promise.resolve(
            vscode.window.showInformationMessage(
                `DevRecall found ${questions.length} new engineering question(s).`,
                "Review Questions"
            )
        ).then(async action => {
        
            if (action !== "Review Questions") {
                return;
            }
        
            const document =
                await vscode.workspace.openTextDocument(sourceFile);
        
            await vscode.window.showTextDocument(document);
        
            await vscode.commands.executeCommand(
                "devrecall.analyzeCurrentFile"
            );
        
        }).catch((error: unknown) => {
            console.error("Unable to open DevRecall review:", error);
        });
    }

    takePending(
        sourceFile: string,
        result: AnalyzerOutput,
        projectRoot: string
    ): GeneratedQuestion[] | undefined {
    
        const key = path.resolve(sourceFile);
    
        const questions = this.pendingQuestions.get(key);
    
        if (!questions) {
            return undefined;
        }
    
        this.pendingQuestions.delete(key);
    
        return questions.filter(question => {
    
            const current = result.analysis.detections.find(
                detection =>
                    detection.symbol === question.detection.symbol &&
                    detection.patternId === question.detection.patternId &&
                    detection.filePath === question.detection.filePath
            );
    
            // Do not present questions based on outdated code.
            if (
                !current ||
                JSON.stringify(current.evidence) !==
                JSON.stringify(question.detection.evidence)
            ) {
                return false;
            }
    
            // Do not present questions answered since generation.
            return !result.memory.decisions.some(decision =>
                decision.status === "accepted" &&
                decision.considerationId ===
                    question.question.considerationId &&
                decision.source.symbol === current.symbol &&
                decision.source.patternId === current.patternId &&
                path.resolve(projectRoot, decision.source.file) ===
                    path.resolve(current.filePath)
            );
        });
    }
}