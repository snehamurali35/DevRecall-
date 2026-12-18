import * as vscode from "vscode";
import * as path from "node:path";
import { QuestionPresenter } from "./ui/QuestionPresenter";
import type { DecisionEvaluation } from "core" with { "resolution-mode": "import" };
import { VerificationPresenter } from "./ui/VerificationPresenter";
import { WorkspaceMonitor } from "./monitoring/WorkspaceMonitor";
import { AutomaticQuestionService } from "./monitoring/AutomaticQuestionService";

export function activate(context: vscode.ExtensionContext) {

    console.log("DevRecall is active!");
    const automaticQuestions =
    new AutomaticQuestionService(
        path.resolve(
            context.extensionPath,
            "..",
            "knowledge"
        )
    );

const monitor = new WorkspaceMonitor(
    path.resolve(
        context.extensionPath,
        "..",
        "analyzer"
    ),
    automaticQuestions
);

    context.subscriptions.push(monitor);

    
    const disposable = vscode.commands.registerCommand(
        "devrecall.analyzeCurrentFile",
        async () => {

            const editor = vscode.window.activeTextEditor;

            if (!editor) {
                vscode.window.showWarningMessage(
                    "DevRecall: No active file."
                );
                return;
            }

            const document = editor.document;

            if (document.languageId !== "java") {
                vscode.window.showWarningMessage(
                    "DevRecall currently supports Java files."
                );
                return;
            }

            if (document.isDirty) {
                vscode.window.showWarningMessage("DevRecall: Save the Java file before analyzing it.");
                return;
            }

            const filePath = document.uri.fsPath;

            const workspaceFolder =
                vscode.workspace.getWorkspaceFolder(document.uri);

            if (!workspaceFolder) {
                vscode.window.showWarningMessage(
                    "Please open a project folder first."
                );
                return;
            }

            const projectRoot = workspaceFolder.uri.fsPath;

            const analyzerPath = path.resolve(
                context.extensionPath,
                "..",
                "analyzer"
            );

            console.log("File:", filePath);
            console.log("Project root:", projectRoot);
            console.log("Analyzer path:", analyzerPath);

            try {
                const {
                    AnalyzerClient,
                    KnowledgeLoader,
                    QuestionGenerator,
                    AIProviderFactory, 
                    DecisionBuilder,
                    DecisionStore,
                    DecisionValidator
                } = await import("core");

                const analyzer = new AnalyzerClient(analyzerPath);

                const result = await vscode.window.withProgress(
                    {
                        location: vscode.ProgressLocation.Notification,
                        title: "DevRecall: Analyzing Java file...",
                        cancellable: false
                    },
                    async () => {

                        console.log("Starting Java analyzer...");

                        const output = await analyzer.analyze(
                            filePath,
                            projectRoot
                        );

                        console.log("Java analyzer completed!");

                        return output;
                    }
                );

                console.log(JSON.stringify(result, null, 2));
                const verificationPresenter =
                new VerificationPresenter();
            
            verificationPresenter.present(result);
                vscode.window.showInformationMessage(
                    `DevRecall detected ${result.analysis.detections.length} engineering patterns.`
                );

                if (result.analysis.detections.length === 0) {
                    return;
                }
                

                const knowledgePath = path.resolve(
                    context.extensionPath,
                    "..",
                    "knowledge"
                );
                
                const knowledgeLoader = new KnowledgeLoader(knowledgePath);
                
                // Try using questions generated automatically.
                let questions = automaticQuestions.takePending(
                    filePath,
                    result,
                    projectRoot
                );
                
                if (questions === undefined) {
                
                    // No cached questions, so use manual generation.
                    const permission =
                        await vscode.window.showInformationMessage(
                            "Generate engineering questions using your configured AI provider?",
                            "Generate Questions",
                            "Cancel"
                        );
                
                    if (permission !== "Generate Questions") {
                        return;
                    }
                
                    const aiProvider = AIProviderFactory.create();
                
                    const questionGenerator = new QuestionGenerator(
                        aiProvider,
                        knowledgeLoader
                    );
                
                    questions = await vscode.window.withProgress(
                        {
                            location: vscode.ProgressLocation.Notification,
                            title: "DevRecall: Generating engineering questions...",
                            cancellable: false
                        },
                        async () => {
                            return await questionGenerator.generate(
                                result,
                                projectRoot
                            );
                        }
                    );
                }
                
                
                if (questions.length === 0) {
                    vscode.window.showInformationMessage(
                        "DevRecall: No new engineering questions."
                    );
                    return;
                }
                
                const presenter = new QuestionPresenter();

                const decisionBuilder = new DecisionBuilder();
                const decisionStore = new DecisionStore(projectRoot);
                const decisionValidator = new DecisionValidator();
                const supportedChecks = await knowledgeLoader.getSupportedChecks();
                
                for (const question of questions) {
                
                    const selected = await presenter.present(
                        question, result.analysis, supportedChecks, decisionValidator
                    );
                
                    if (!selected) {
                        continue;
                    }
                
                    const decision = decisionBuilder.build(
                        question,
                        selected,
                        projectRoot
                    );
                
                    console.log(
                        "Proposed decision:",
                        JSON.stringify(decision, null, 2)
                    );
                
                    // Check the latest saved source and configuration, not just the
                    // potentially stale snapshot taken before question generation.
                    if (document.isDirty) {
                        vscode.window.showWarningMessage(
                            "DevRecall: Java file has unsaved edits. Save and reanalyze before recording."
                        );
                        continue;
                    }

                    const latest = await analyzer.analyze(filePath, projectRoot);
                    const current = latest.analysis.detections.find(detection =>
                        detection.symbol === question.detection.symbol &&
                        detection.patternId === question.detection.patternId &&
                        detection.filePath === question.detection.filePath
                    );
                    if (!current ||
                        JSON.stringify(current.evidence) !== JSON.stringify(question.detection.evidence)) {
                        vscode.window.showWarningMessage(
                            "DevRecall: Code evidence changed. Reanalyze before recording this decision."
                        );
                        continue;
                    }

                    let evaluation: DecisionEvaluation;
                    try {
                        evaluation = decisionValidator.validate(decision, latest.analysis, supportedChecks);
                    } catch (error) {
                        vscode.window.showWarningMessage(
                            `DevRecall: Decision was not recorded. ${String(error)}`
                        );
                        continue;
                    }

                    if (document.isDirty) {
                        vscode.window.showWarningMessage("DevRecall: Save and reanalyze your edits before recording.");
                        continue;
                    }
                    await decisionStore.save(decision);
                
                    if (!selected.intentConfirmed) {
                        vscode.window.showInformationMessage("DevRecall: Concern recorded as unresolved.");
                    } else if (evaluation.status === "VIOLATED") {
                        vscode.window.showWarningMessage(
                            `DevRecall: Intent recorded, but the condition is already violated. ` +
                            `Expected ${decision.condition?.check} ${decision.condition?.operator} ${evaluation.expected}; ` +
                            `actual ${evaluation.actual}. ${decision.consequence}`
                        );
                    } else if (evaluation.status === "UNKNOWN") {
                        vscode.window.showWarningMessage(
                            "DevRecall: Intent recorded, but the condition could not be verified. " +
                            "It will be checked again when the required context is available."
                        );
                    } else if (evaluation.status === "UNMONITORED") {
                        vscode.window.showInformationMessage(
                            "DevRecall: Intent recorded without an automatic check. " +
                            `AI assessment (not verified): ${selected.currentCodeImpact}`
                        );
                    } else {
                        vscode.window.showInformationMessage(
                            "DevRecall: Intent recorded. The monitored condition currently holds. " +
                            "This does not establish overall implementation correctness."
                        );
                    }
                }

            } catch (error) {

                console.error("DevRecall analysis failed:", error);

                vscode.window.showErrorMessage(
                    `DevRecall analysis failed: ${String(error)}`
                );
            }
        }
    );

    context.subscriptions.push(disposable);
}

export function deactivate() {}