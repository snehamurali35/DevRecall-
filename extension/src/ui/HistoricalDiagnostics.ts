import * as vscode from "vscode";
import * as path from "node:path";
import type { HistoricalLocation, SemanticReviewJob, SemanticReviewResult } from "core" with { "resolution-mode": "import" };

type Finding = {
    root: string;
    file: string;
    contextFiles: Set<string>;
    diagnostic: vscode.Diagnostic;
    stillCurrent: () => Promise<boolean>;
};

/** One collection for advisory historical findings, separate from compiler diagnostics. */
export class HistoricalDiagnostics implements vscode.Disposable {
    private readonly collection = vscode.languages.createDiagnosticCollection("DevRecall");
    private readonly findings = new Map<string,Finding>();
    private readonly subscriptions: vscode.Disposable[] = [];
    private disposed = false;

    constructor() {
        // Remove stale ranges immediately, including before an edit is saved.
        this.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event => {
            if (event.contentChanges.length && event.document.uri.scheme === "file") {
                this.invalidate(event.document.uri.fsPath);
            }
        }));
        // Also invalidate changes from Git, another editor or deletion.
        for (const pattern of ["**/*.java","**/decisions.json"]) {
            const watcher = vscode.workspace.createFileSystemWatcher(pattern);
            watcher.onDidChange(uri => this.invalidate(uri.fsPath));
            watcher.onDidCreate(uri => this.invalidate(uri.fsPath));
            watcher.onDidDelete(uri => this.invalidate(uri.fsPath));
            this.subscriptions.push(watcher);
        }
        this.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration("devrecall.experimentalSemanticVerification")) this.clear();
        }));
        this.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.clear()));
    }

    reconcile(file: string, activeKeys: Set<string>): void {
        for (const [key,finding] of this.findings) {
            if (finding.file === path.resolve(file) && !activeKeys.has(key)) this.remove(key);
        }
    }

    remove(key: string): void {
        const finding = this.findings.get(key);
        if (!finding) return;
        this.findings.delete(key);
        this.refresh(finding.file);
    }

    private invalidate(file: string): void {
        const absolute = path.resolve(file);
        for (const [key,finding] of this.findings) {
            if (finding.contextFiles.has(absolute)) {
                this.remove(key);
            } else if (path.resolve(finding.root,"decisions.json") === absolute) {
                // Another answer was saved, or this decision was confirmed: the code still breaks it. A replaced one is no longer checked.
                void finding.stillCurrent().then(current => {
                    if (!current && this.findings.get(key) === finding) {this.remove(key);}
                });
            }
        }
    }

    private refresh(file: string): void {
        if (this.disposed) return;
        const diagnostics = [...this.findings.values()].filter(f => f.file === file).map(f => f.diagnostic);
        const uri = vscode.Uri.file(file);
        if (diagnostics.length) {
            this.collection.set(uri,diagnostics);
        } else {
            this.collection.delete(uri);
        }
    }

    async publish(
        root: string, job: SemanticReviewJob, result: SemanticReviewResult,
        location: HistoricalLocation, anchor: HistoricalLocation | undefined,
        stillCurrent: () => Promise<boolean>
    ): Promise<boolean> {
        if (this.disposed || (result.status !== "POTENTIAL_CONFLICT" && !result.needsReview)) return false;
        const uri = vscode.Uri.file(location.file);
        let document: vscode.TextDocument;
        try {
            document = await vscode.workspace.openTextDocument(uri);
        } catch {
            return false;
        }
        // Range comes from JavaParser's current method declaration, not an
        // AI-supplied or historical line number. Do not invent a statement location.
        const lineIndex = location.lineNumber - 1;
        if (lineIndex < 0 || lineIndex >= document.lineCount || document.isDirty || !await stillCurrent()) {
            return false;
        }
        if (this.disposed || document.isDirty || lineIndex >= document.lineCount) return false;
        const line = document.lineAt(lineIndex);
        const range = new vscode.Range(lineIndex,line.firstNonWhitespaceCharacterIndex,lineIndex,line.text.length);
        const requirement = job.decision.requirement ?? job.decision.reason;
        const detail = [
            result.readFromCode ? "Goes against a saved decision. DevRecall read this from the code."
                : result.status === "POTENTIAL_CONFLICT"
                ? "Potential historical conflict — AI assessment (not a verified violation)."
                : "A condition behind a remembered requirement changed. A conflict could not be ruled out.",
            result.explanation,
            ...(result.change ? ["Computed change: " + result.change] : []),
            "Remembered requirement: " + requirement,
            "Possible consequence: " + (result.consequence ?? job.decision.consequence)
        ].join("\n");
        const diagnostic = new vscode.Diagnostic(range,detail,vscode.DiagnosticSeverity.Warning);
        diagnostic.source = result.readFromCode ? "DevRecall" : "DevRecall (AI)";
        diagnostic.code = job.decision.id;
        if (anchor && (anchor.file !== location.file || anchor.lineNumber !== location.lineNumber)) {
            diagnostic.relatedInformation = [
                new vscode.DiagnosticRelatedInformation(
                    new vscode.Location(vscode.Uri.file(anchor.file),new vscode.Position(anchor.lineNumber-1,0)),
                    "Original decision location: " + requirement
                )
            ];
        }
        const file = path.resolve(location.file);
        const contextFiles = new Set([
            file,path.resolve(root,job.decision.source.file),
            ...(job.contextFiles ?? []).map(f => path.resolve(root,f))
        ]);
        const old = this.findings.get(job.key);
        this.findings.set(job.key,{root,file,contextFiles,diagnostic,stillCurrent});
        if (old && old.file !== file) this.refresh(old.file);
        this.refresh(file);
        return true;
    }

    async reveal(key: string): Promise<void> {
        const finding = this.findings.get(key);
        if (!finding) {
            void vscode.window.showInformationMessage("DevRecall: This warning is no longer current.");
            return;
        }
        const editor = await vscode.window.showTextDocument(vscode.Uri.file(finding.file));
        if (this.findings.get(key) !== finding) return;
        editor.selection = new vscode.Selection(finding.diagnostic.range.start,finding.diagnostic.range.end);
        editor.revealRange(finding.diagnostic.range,vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    private clear(): void {
        this.findings.clear();
        if (!this.disposed) this.collection.clear();
    }

    dispose(): void {
        this.clear();
        this.disposed = true;
        this.subscriptions.forEach(item => item.dispose());
        this.collection.dispose();
    }
}
