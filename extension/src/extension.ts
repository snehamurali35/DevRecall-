import * as vscode from "vscode";
import * as path from "node:path";
import { QuestionPresenter } from "./ui/QuestionPresenter";
import type { DecisionEvaluation } from "core" with { "resolution-mode": "import" };
import { VerificationPresenter } from "./ui/VerificationPresenter";
import { WorkspaceMonitor } from "./monitoring/WorkspaceMonitor";
import { AutomaticQuestionService } from "./monitoring/AutomaticQuestionService";
import { SemanticVerificationService } from "./monitoring/SemanticVerificationService";
import { addValuesToDecisions } from "./ui/AddValues";
import { reviewProposedAnalyses } from "./ui/AnalysisReview";
import { chooseDecision } from "./ui/EvidencePanel";

export function activate(context: vscode.ExtensionContext) {

    console.log("DevRecall is active!");
    const semanticVerification = new SemanticVerificationService(
        context.workspaceState, path.resolve(context.extensionPath,"..","analyzer")
    );
    const automaticQuestions =
    new AutomaticQuestionService(
        path.resolve(
            context.extensionPath,
            "..",
            "knowledge"
        ),
        semanticVerification
    );

const monitor = new WorkspaceMonitor(
    path.resolve(
        context.extensionPath,
        "..",
        "analyzer"
    ),
    automaticQuestions
);

    semanticVerification.onDecisionChanged = file => monitor.recheck(file);
    context.subscriptions.push(monitor,semanticVerification);
    // VS Code hides messages after some seconds. This entry stays until everything is answered.
    const status = vscode.window.createStatusBarItem("devrecall.waiting", vscode.StatusBarAlignment.Left, 100);
    status.name = "DevRecall";
    status.command = "devrecall.openWaiting";
    const showWaiting = () => {
        const warnings = semanticVerification.warnings().length, sum = (files: { count: number }[]) => files.reduce((all, { count }) => all + count, 0), questions = sum(automaticQuestions.waiting()), open = sum(automaticQuestions.open());
        const parts = [[warnings, "warning"], [questions, "question"], [open, "open decision"]].flatMap(([count, word]) => count ? [`${count} ${word}${count === 1 ? "" : "s"}`] : []);
        status.text = `${warnings ? "$(warning)" : "$(question)"} DevRecall: ${parts.join(", ")}`;
        status.tooltip = "Waiting for you. Click to open.";
        status.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
        if (parts.length) { status.show(); } else { status.hide(); }
    };
    semanticVerification.onWarnings = automaticQuestions.onPending = showWaiting;
    context.subscriptions.push(status, vscode.commands.registerCommand("devrecall.openWaiting", async () => {
        const items = [
            ...semanticVerification.warnings().map(({ id, text }) => ({ label: "$(warning) " + text, detail: "Fix the code or change the decision", open: async () => semanticVerification.review(id) })),
            ...automaticQuestions.waiting().map(({ file, count }) => ({ label: `$(question) ${count} question${count === 1 ? "" : "s"} about ${path.basename(file)}`, detail: "", open: async () => {
                await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
                await vscode.commands.executeCommand("devrecall.analyzeCurrentFile");
            } })),
            ...automaticQuestions.open().map(({ file, count }) => ({ label: `$(list-unordered) ${count} open decision${count === 1 ? "" : "s"} in ${path.basename(file)}`, detail: "Prepare the next questions about them", open: async () => {
                automaticQuestions.requestOpen(file);
                monitor.recheck(file);
            } }))
        ];
        const picked = items.length > 1 ? await vscode.window.showQuickPick(items, { title: "DevRecall is waiting for you" }) : items[0];
        await picked?.open();
    }));
    // Read the project before the first save. Built during that save, the index would already hold the new code,
    // and discovery could not tell what changed.
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const settings = vscode.workspace.getConfiguration("devrecall", folder.uri);
        if (vscode.workspace.isTrusted && process.env.AI_PROVIDER?.toLowerCase() === "ollama" &&
            settings.get<boolean>("experimentalDiscovery", false) && settings.get<boolean>("experimentalAgenticDiscovery", false)) {
            void semanticVerification.projectIndex(folder.uri.fsPath);
        }
    }
    // A message that was closed can be opened again from the entry in Problems.
    context.subscriptions.push(vscode.commands.registerCommand("devrecall.reviewWarning", (id: string) => semanticVerification.review(id)),
        vscode.languages.registerCodeActionsProvider({ language: "java", scheme: "file" }, { provideCodeActions: (_document, _range, { diagnostics }) => diagnostics.filter(item => item.source === "DevRecall (AI)").map(item => {
            const action = new vscode.CodeAction("DevRecall: Fix the code or change the decision", vscode.CodeActionKind.QuickFix);
            action.command = { command: "devrecall.reviewWarning", title: action.title, arguments: [item.code] };
            action.diagnostics = [item];
            return action;
        }) }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));
    context.subscriptions.push(vscode.commands.registerCommand("devrecall.reviewProposedAnalyses", async () => {
        const active = vscode.window.activeTextEditor?.document.uri;
        const folder = (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
        if (!folder || !vscode.workspace.isTrusted) {
            vscode.window.showInformationMessage("DevRecall: Open a trusted workspace folder to review analyses.");
            return;
        }
        await reviewProposedAnalyses(folder.uri.fsPath);
    }));
    context.subscriptions.push(vscode.commands.registerCommand("devrecall.showDecisions", async () => {
        const active = vscode.window.activeTextEditor?.document.uri, folder = (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
        if (!folder) { return void vscode.window.showInformationMessage("DevRecall: Open a folder to see its decisions."); }
        try {
            await chooseDecision(folder.uri.fsPath, active?.fsPath);
        } catch (error) {
            vscode.window.showErrorMessage("DevRecall: The decisions could not be read. " + String(error));
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand("devrecall.addValuesToDecisions", async () => {
        const active = vscode.window.activeTextEditor?.document.uri;
        const folder = (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
        if (!folder || !vscode.workspace.isTrusted) {
            vscode.window.showInformationMessage("DevRecall: Open a trusted workspace folder to update saved decisions.");
            return;
        }
        try {
            await addValuesToDecisions(folder.uri.fsPath, context.asAbsolutePath(path.join("..","analyzer")));
        } catch (error) {
            vscode.window.showErrorMessage("DevRecall: Saved decisions were not updated. " + String(error));
        }
    }));

    
    let asking = false;
    const disposable = vscode.commands.registerCommand(
        "devrecall.analyzeCurrentFile",
        async () => {

            // The list stays open while another file is shown. A second one would close it.
            if (asking) {
                vscode.window.showInformationMessage("DevRecall: A question is already open. Answer it, or press Esc to answer it later.");
                return;
            }
            let mine = false;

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
                    ReviewService,
                    discoveryEligible,
                    discoveryFingerprint,
                    isQuestionCurrent,
                    isQuestionReviewed,
                    investigatedSources,
                    dependenciesFromInvestigation,
                    mergeDependencies,
                    linkDependencies,
                    AIProviderFactory, 
                    DecisionBuilder,
                    notInCodeYet,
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

                const discoveryEnabled = vscode.workspace.isTrusted &&
                    vscode.workspace.getConfiguration("devrecall", document.uri)
                        .get<boolean>("experimentalDiscovery", false) &&
                    process.env.AI_PROVIDER?.toLowerCase() === "ollama";
                if (result.analysis.detections.length === 0 &&
                    !(discoveryEnabled && discoveryEligible(result))) {
                    return;
                }
                

                const knowledgePath = path.resolve(
                    context.extensionPath,
                    "..",
                    "knowledge"
                );
                
                const knowledgeLoader = new KnowledgeLoader(knowledgePath);
                
                // Try using questions generated automatically.
                let questions = await automaticQuestions.takePending(
                    filePath,
                    result,
                    projectRoot
                );
                
                if (questions === undefined) {
                
                    // No cached questions, so use manual generation.
                    const permission =
                        await vscode.window.showInformationMessage(
                            discoveryEnabled
                                ? "Generate questions, including experimental discovery from Java method facts, using local Ollama?"
                                : "Generate engineering questions using your configured AI provider?",
                            "Generate Questions",
                            "Cancel"
                        );
                
                    if (permission !== "Generate Questions") {
                        return;
                    }
                
                    const aiProvider = AIProviderFactory.create();
                
                    const agentIndex = discoveryEnabled && vscode.workspace.getConfiguration("devrecall", document.uri)
                    .get<boolean>("experimentalAgenticDiscovery",false)
                    ? await semanticVerification.projectIndex(projectRoot) : undefined;
                const questionGenerator = new ReviewService(
                        aiProvider,
                        knowledgeLoader,
                        discoveryEnabled ? AIProviderFactory.createLocalDiscovery() : undefined,
                        agentIndex ? { index:agentIndex,
                            isFresh: file => semanticVerification.ensureCurrent(projectRoot,agentIndex,file),
                            onStep: step => console.log("DevRecall agent step:",JSON.stringify(step)),
                            probe: { ...await semanticVerification.discoveryProbe(projectRoot,agentIndex),
                                checked: true, onFacts: facts => semanticVerification.recordFacts(projectRoot, facts),
                                onOpen: (symbol, decisions) => { const method = result.analysis.sourceFacts?.methods.find(entry => entry.symbol === symbol); if (method) { automaticQuestions.keepOpen(filePath, symbol, discoveryFingerprint(method), decisions); } } }
                        } : undefined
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
                    automaticQuestions.keep(filePath, questions);
                }
                
                
                // An open warning asks what applies to that method: fix the code or change the decision.
                const undecided = semanticVerification.openMethods(), prepared = questions.length;
                questions = questions.filter(question => question.discoveryOrigin !== "ai-discovered" || !undecided.has(question.detection.symbol));
                if (questions.length < prepared && !questions.length) {
                    vscode.window.showInformationMessage("DevRecall: This change goes against a decision. Choose in the warning whether to fix the code or change the decision.");
                    return;
                }
                if (questions.length === 0) {
                    vscode.window.showInformationMessage(
                        "DevRecall: No new engineering questions."
                    );
                    return;
                }
                
                const presenter = new QuestionPresenter();
                const listed = await presenter.overview(questions, await automaticQuestions.openTopics(filePath));
                if (!listed) { return; }
                questions = listed;

                const decisionBuilder = new DecisionBuilder();
                const decisionStore = new DecisionStore(projectRoot);
                const decisionValidator = new DecisionValidator();
                const supportedChecks = await knowledgeLoader.getSupportedChecks();
                
                // Methods whose current code breaks a decision that was just confirmed.
                const toBeCorrected = new Set<string>();
                if (asking) { return; }
                asking = mine = true;
                for (const question of questions) {

                    // The other questions are about code that is going to change. An answer would record the broken version as intent.
                    if (toBeCorrected.has(question.detection.symbol) && !question.detection.evidence?.earlier) {
                        console.log("DevRecall: Question left out until the code is changed:", question.question.question);
                        automaticQuestions.settle(filePath, question);
                        continue;
                    }
                
                    // The question speaks of people and things. The lines it is about are marked in the editor.
                    markLines(document, (question.detection.evidence?.change as { places?: string[] } | undefined)?.places ?? []);
                    const selected = await presenter.present(
                        question, result.analysis, supportedChecks, decisionValidator
                    );
                
                    if (!selected) {
                        continue;
                    }
                    if (selected.nothing) {
                        automaticQuestions.settle(filePath, question);
                        continue;
                    }
                
                    if (selected.keepsEarlier) {
                        // Nothing new to record: the decision stays, and verification keeps checking the code against it.
                        const example = question.detection.evidence?.example as { inputs: string; result: string } | undefined;
                        try {
                            await decisionStore.confirmAgain(selected.keepsEarlier, new Date().toISOString().slice(0, 10) +
                                (example ? `, when with ${example.inputs} the method ${example.result}` : ""));
                            if (semanticVerification.conflicting(true).has(selected.keepsEarlier)) {toBeCorrected.add(question.detection.symbol);}
                            automaticQuestions.settle(filePath, question);
                            vscode.window.showInformationMessage("DevRecall: The earlier decision was confirmed. If the current code breaks it, the warning stays until the code is changed.");
                        } catch (error) {
                            vscode.window.showWarningMessage("DevRecall: The confirmation could not be saved. " + String(error));
                        }
                        continue;
                    }

                    const decision = decisionBuilder.build(
                        question,
                        selected,
                        projectRoot,
                        result.analysis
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
                    // Evidence the agent retrieved from linked methods and remembered decisions must still
                    // match what the question was generated from. Verify against a fresh project snapshot.
                    const investigated = investigatedSources(question);
                    const linkedFiles = investigated.filter(source => source.kind === "method").map(source => source.file);
                    let linkedIndex: Awaited<ReturnType<typeof semanticVerification.freshIndex>>;
                    if (investigated.length) {
                        linkedIndex = await semanticVerification.freshIndex(latest, projectRoot);
                        if (!linkedIndex || !await semanticVerification.verifyCurrent(projectRoot, linkedIndex, linkedFiles)) {
                            vscode.window.showWarningMessage(
                                "DevRecall: Linked code used as evidence could not be verified. Reanalyze before recording this decision."
                            );
                            continue;
                        }
                    }
                    const snapshot = linkedIndex;
                    if (!isQuestionCurrent(question, latest,
                        snapshot ? { method: (file, symbol) => snapshot.method(file, symbol)?.method } : undefined)) {
                        vscode.window.showWarningMessage(
                            "DevRecall: Code evidence changed. Reanalyze before recording this decision."
                        );
                        continue;
                    }

                    if (isQuestionReviewed(question, latest, projectRoot)) {
                        vscode.window.showInformationMessage("DevRecall: This concern has already been reviewed.");
                        automaticQuestions.settle(filePath, question);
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
                    try {
                        const dependencies = await semanticVerification.captureDependencies(
                            decision,latest,projectRoot,filePath,{index:linkedIndex,verifyFiles:linkedFiles});
                        // Files that supplied cited evidence (e.g. an upstream caller) become candidates for
                        // future historical review. The downstream call walk alone cannot see them.
                        const provenance = decision.status === "accepted" ? dependenciesFromInvestigation(question) : [];
                        if (dependencies !== undefined || provenance.length) {
                            decision.dependencies = mergeDependencies(dependencies ?? [],provenance);
                            linkDependencies(decision);
                        }
                        if (linkedFiles.length && linkedIndex &&
                            !await semanticVerification.verifyCurrent(projectRoot,linkedIndex,linkedFiles)) {
                            vscode.window.showWarningMessage("DevRecall: Linked source changed while recording. Reanalyze.");
                            continue;
                        }
                        if (document.isDirty) {
                            vscode.window.showWarningMessage("DevRecall: Source changed while recording. Save and reanalyze.");
                            continue;
                        }
                        await (selected.replaces ? decisionStore.replace(decision, selected.replaces) : decisionStore.save(decision));
                        automaticQuestions.settle(filePath, question);
                        console.log("DevRecall: Recorded decision:",JSON.stringify(decision,null,2));
                    } catch (error) {
                        vscode.window.showWarningMessage(
                            `DevRecall: Decision could not be saved. ${String(error)}`
                        );
                        continue;
                    }
                
                    if (selected.dismissed) {
                        vscode.window.showInformationMessage(selected.label === "This can't happen" ? "DevRecall: Remembered that this can't happen." : "DevRecall: Discovery dismissed. Feedback recorded for this evidence.");
                    } else if (!selected.intentConfirmed) {
                        vscode.window.showInformationMessage("DevRecall: Concern recorded as unresolved.");
                    } else if (evaluation.status === "VIOLATED") {
                        vscode.window.showWarningMessage(
                            `DevRecall: Intent recorded, but the condition is already violated. ` +
                            `Expected ${decision.condition?.check} ${decision.condition?.operator} ${evaluation.expected}; ` +
                            `actual ${evaluation.actual}. This verifies the condition, not overall correctness.`
                        );
                    } else if (evaluation.status === "UNKNOWN") {
                        vscode.window.showWarningMessage(
                            "DevRecall: Intent recorded, but the condition could not be verified. " +
                            "It will be checked again when the required context is available."
                        );
                    } else if (decision.check && selected.check) {
                        vscode.window.showInformationMessage(`DevRecall: Saved: "${selected.label}". ${selected.currentCodeImpact} Later code is checked for this: ${selected.check.looksFor}.`);
                    } else if (evaluation.status === "UNMONITORED" && notInCodeYet(decision)) {
                        vscode.window.showWarningMessage("DevRecall: Saved as your intent, but the current code doesn't seem to do this yet: " + (decision.requirement ?? decision.reason));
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
                const open = (await automaticQuestions.openTopics(filePath)).length;
                if (open && !automaticQuestions.waiting().some(({ file }) => file === path.resolve(filePath))) {
                    void vscode.window.showInformationMessage(`DevRecall: ${open} more decision${open === 1 ? " is" : "s are"} open in this code.`, "Prepare Questions").then(choice => {
                        if (choice) { automaticQuestions.requestOpen(filePath); monitor.recheck(filePath); }
                    });
                }

            } catch (error) {

                console.error("DevRecall analysis failed:", error);

                vscode.window.showErrorMessage(
                    `DevRecall analysis failed: ${String(error)}`
                );
            } finally {
                if (mine) { asking = false; }
            }
        }
    );

    context.subscriptions.push(disposable);
}

/** Selects the lines a question is about. They are looked up by their text, because the analyzer formats the code in its own way. */
function markLines(document: vscode.TextDocument, places: string[]): void {
    const editor = vscode.window.visibleTextEditors.find(shown => shown.document === document), flat = (text: string) => text.replace(/\s+/g, ""), wanted = new Set(places.map(flat));
    const found = Array.from({ length: document.lineCount }, (_, i) => document.lineAt(i)).filter(line => wanted.has(flat(line.text)));
    if (!editor || !found.length) { return; }
    editor.selections = found.map(line => new vscode.Selection(line.range.end, new vscode.Position(line.lineNumber, line.firstNonWhitespaceCharacterIndex)));
    editor.revealRange(new vscode.Range(found[0].range.start, found[found.length - 1].range.end), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

export function deactivate() {}