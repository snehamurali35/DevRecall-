import * as vscode from "vscode";

import type {
    AnalyzerOutput,
    GeneratedQuestion
} from "core" with { "resolution-mode": "import" };
import * as path from "node:path";
import { SemanticVerificationService } from "./SemanticVerificationService";
export class AutomaticQuestionService {

    private readonly lastEvidence =
        new Map<string, string>();

    private readonly pendingQuestions =
        new Map<string, GeneratedQuestion[]>();

    constructor(
        private readonly knowledgePath: string,
        private readonly semanticVerification: SemanticVerificationService
    ) {}

    // Keep slow AI generation off the historical verification scheduler.
    private readonly queued = new Map<string, { result: AnalyzerOutput; projectRoot: string; sourceFile: string }>();
    private generating = false;

    enqueue(result: AnalyzerOutput, projectRoot: string, sourceFile: string): void {
        const key = path.resolve(sourceFile);
        this.queued.set(key, { result, projectRoot, sourceFile: key });
        if (!this.generating) {void this.drain();}
    }

    private async drain(): Promise<void> {
        if (this.generating) {return;}
        this.generating = true;
        try {
            while (this.queued.size > 0) {
                const next = this.queued.entries().next().value;
                if (!next) {break;}
                const [key, job] = next;
                this.queued.delete(key);
                try {
                    await this.process(job.result, job.projectRoot, job.sourceFile);
                } catch (error) {
                    console.error("DevRecall automatic question generation failed:", key, error);
                }
            }
        } finally {
            this.generating = false;
        }
    }

    async process(
        result: AnalyzerOutput,
        projectRoot: string,
        sourceFile: string
    ): Promise<void> {

        // Initially restrict background AI to local Ollama.
        if (process.env.AI_PROVIDER?.toLowerCase() !== "ollama") {
            return;
        }

        // Run remembered intent review first even when there are zero new detections.
        // Keep it on the same serial local-AI queue, separate from deterministic verification.
        try {
            await this.semanticVerification.process(result, projectRoot, sourceFile,
                () => this.queued.has(sourceFile));
        } catch (error) {
            console.error("DevRecall historical semantic review failed:", error);
        }
        if (this.queued.has(sourceFile)) {
            return;
        }
        const {
            KnowledgeLoader,
            AIProviderFactory,
            ReviewService,
            discoveryEligible,
            reviewSignature
        } = await import("core");
        const enabled = vscode.workspace.isTrusted &&
            vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(sourceFile))
                .get<boolean>("experimentalDiscovery", false);
        if (result.analysis.detections.length === 0 && !(enabled && discoveryEligible(result))) {
            this.pendingQuestions.delete(sourceFile);
            this.lastEvidence.delete(sourceFile);
            return;
        }

        const signature = reviewSignature(result, enabled, projectRoot, sourceFile);

        // Do not repeatedly generate questions for identical evidence.
        if (this.lastEvidence.get(sourceFile) === signature) {
            return;
        }

        // Discard questions generated for the old implementation.
        this.pendingQuestions.delete(sourceFile);

        const loader =
            new KnowledgeLoader(this.knowledgePath);

        const provider =
            AIProviderFactory.create();

        const agentic = enabled && vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(sourceFile))
            .get<boolean>("experimentalAgenticDiscovery", false);
        const index = agentic ? await this.semanticVerification.projectIndex(projectRoot) : undefined;

        const generator =
            new ReviewService(provider, loader,
                enabled ? AIProviderFactory.createLocalDiscovery() : undefined,
                index ? {
                    index,
                    maxSteps: 3,
                    isFresh: file => this.semanticVerification.ensureCurrent(projectRoot, index, file),
                    onStep: step => console.log("DevRecall agent step:", JSON.stringify(step))
                } : undefined);

        const questions = await generator.generate(
            result,
            projectRoot
        );

        // A newer saved snapshot was received while the model was working.
        // Let the queued job handle it instead of presenting stale questions.
        if (this.queued.has(sourceFile)) {return;}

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

    async takePending(
        sourceFile: string,
        result: AnalyzerOutput,
        projectRoot: string
    ): Promise<GeneratedQuestion[] | undefined> {
    
        const key = path.resolve(sourceFile);
    
        const questions = this.pendingQuestions.get(key);
    
        if (!questions) {
            return undefined;
        }
    
        this.pendingQuestions.delete(key);
        const { isQuestionCurrent, isQuestionReviewed, investigatedSources } = await import("core");
        // Display-time check uses the cached index only; confirmation re-verifies against a fresh snapshot.
        const cached = this.semanticVerification.cachedIndex(projectRoot);
        const context = cached ? { method: (file: string, symbol: string) => cached.method(file, symbol)?.method } : undefined;
        const enabled = vscode.workspace.isTrusted &&
            process.env.AI_PROVIDER?.toLowerCase() === "ollama" &&
            vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(sourceFile))
                .get<boolean>("experimentalDiscovery", false);
        return questions.filter(question =>
            (question.discoveryOrigin !== "ai-discovered" || enabled) &&
            isQuestionCurrent(question, result, investigatedSources(question).length ? context : undefined) &&
            !isQuestionReviewed(question, result, projectRoot)
        );
    }
}
