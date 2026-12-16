import * as vscode from "vscode";
import * as path from "node:path";

export function activate(context: vscode.ExtensionContext) {

    console.log("DevRecall is active!");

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
                const { AnalyzerClient } = await import("core");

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

                vscode.window.showInformationMessage(
                    `DevRecall detected ${result.analysis.detections.length} engineering patterns.`
                );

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