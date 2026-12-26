
import * as vscode from "vscode";
import * as path from "node:path";
import { AutomaticQuestionService } from "./AutomaticQuestionService";
import { VerificationPresenter } from
    "../ui/VerificationPresenter";

export class WorkspaceMonitor implements vscode.Disposable {

    private readonly watchers: vscode.FileSystemWatcher[] = [];

    private readonly pending = new Map<string, Set<string>>();

    private readonly reportedViolations = new Map<string, string>();

    private readonly presenter = new VerificationPresenter();

    private timer: ReturnType<typeof setTimeout> | undefined;

    private running = false;

    private disposed = false;

    constructor(private readonly analyzerPath: string, 
        private readonly automaticQuestions: AutomaticQuestionService
    ) {

        this.watch("**/*.java");
        this.watch("**/deployment.yaml");
    }

    private watch(pattern: string): void {

        const watcher =
            vscode.workspace.createFileSystemWatcher(pattern);

        watcher.onDidChange(uri => this.enqueue(uri));
        watcher.onDidCreate(uri => this.enqueue(uri));
        watcher.onDidDelete(uri => this.enqueue(uri));

        this.watchers.push(watcher);
    }

    /** As after a save: a warning was settled, and questions that waited for that can be asked. */
    recheck(file: string): void {
        this.enqueue(vscode.Uri.file(file));
    }

    private enqueue(uri: vscode.Uri): void {

        if (this.disposed || !vscode.workspace.isTrusted) {
            return;
        }

        if (uri.scheme !== "file") {
            return;
        }

        const folder =
            vscode.workspace.getWorkspaceFolder(uri);

        if (!folder) {
            return;
        }

        const projectRoot = folder.uri.fsPath;

        const changedFiles =
            this.pending.get(projectRoot) ?? new Set<string>();

        changedFiles.add(path.resolve(uri.fsPath));

        this.pending.set(projectRoot, changedFiles);

        this.schedule();
    }

    private schedule(): void {

        if (this.timer) {
            clearTimeout(this.timer);
        }

        this.timer = setTimeout(() => {
            void this.verifyChanges();
        }, 750);
    }

    private async verifyChanges(): Promise<void> {

        if (this.running || this.disposed) {
            return;
        }

        this.running = true;

        const changes = new Map(this.pending);
        this.pending.clear();

        try {

            const { AnalyzerClient, DecisionStore, KnowledgeLoader } =
                await import("core");

            const analyzer =
                new AnalyzerClient(this.analyzerPath);

            const checks = await new KnowledgeLoader(
                path.resolve(this.analyzerPath, "..", "knowledge")
            ).getSupportedChecks();

            for (const [projectRoot, changedFiles] of changes) {

                const store = new DecisionStore(projectRoot);

                const memory = await store.load();

                const affectedSources =
                    new Map<string, Set<string>>();

                for (const decision of memory.decisions) {

                    if (
                        decision.status !== "accepted" ||
                        !decision.condition
                    ) {
                        continue;
                    }

                    const sourceFile = path.resolve(
                        projectRoot,
                        decision.source.file
                    );

                    const relative = path.relative(
                        projectRoot,
                        sourceFile
                    );

                    if (
                        relative === ".." ||
                        relative.startsWith(".." + path.sep) ||
                        path.isAbsolute(relative)
                    ) {
                        continue;
                    }

                    const sourceChanged =
                        changedFiles.has(sourceFile);

                    const check = checks.find(item => item.checkId === decision.condition?.check);
                    const configurationChanged = check?.configurationFiles?.some(
                        file => changedFiles.has(path.resolve(projectRoot, file))
                    ) ?? false;

                    if (!sourceChanged && !configurationChanged) {
                        continue;
                    }

                    const decisionIds =
                        affectedSources.get(sourceFile) ??
                        new Set<string>();

                    decisionIds.add(decision.id);

                    affectedSources.set(sourceFile, decisionIds);
                }
                // Analyze changed Java files even if no decisions exist yet.
                for (const changedFile of changedFiles) {

                    if (
                        changedFile.endsWith(".java") &&
                        !path.relative(projectRoot, changedFile).split(path.sep)
                            .some(segment => ["target", "build", ".git", "node_modules"].includes(segment)) &&
                        !affectedSources.has(changedFile)
                    ) {
                        affectedSources.set(
                            changedFile,
                            new Set<string>()
                        );
                    }
                }

                for (const [sourceFile, decisionIds] of affectedSources) {

                    try {

                        console.log(
                            "DevRecall: Automatically verifying",
                            sourceFile
                        );

                        const result = await analyzer.analyze(
                            sourceFile,
                            projectRoot
                        );

                        const newViolations =
                            result.verificationResults.filter(
                                verification => {

                                    if (!decisionIds.has(
                                        verification.decisionId
                                    )) {
                                        return false;
                                    }

                                    const key = projectRoot +
                                        ":" + verification.decisionId;

                                    if (
                                        verification.status ===
                                        "SATISFIED"
                                    ) {
                                        this.reportedViolations.delete(key);
                                        return false;
                                    }

                                    if (
                                        verification.status !==
                                        "VIOLATED"
                                    ) {
                                        console.log(
                                            "DevRecall: Unable to verify",
                                            verification.decisionId
                                        );
                                        return false;
                                    }

                                    const signature =
                                        JSON.stringify([
                                            verification.expected,
                                            verification.actual
                                        ]);

                                    if (
                                        this.reportedViolations.get(key) ===
                                        signature
                                    ) {
                                        return false;
                                    }

                                    this.reportedViolations.set(
                                        key,
                                        signature
                                    );

                                    return true;
                                }
                            );

                        this.presenter.present({
                            ...result,
                            verificationResults: newViolations
                        });
                        if (changedFiles.has(sourceFile)) {

                            this.automaticQuestions.enqueue(
                                result,
                                projectRoot,
                                sourceFile
                            );
                        }

                    } catch (error) {

                        console.error(
                            "DevRecall automatic verification failed:",
                            sourceFile,
                            error
                        );
                    }
                }
            }

        } catch (error) {

            console.error(
                "DevRecall monitoring failed:",
                error
            );

        } finally {

            this.running = false;

            if (!this.disposed && this.pending.size > 0) {
                this.schedule();
            }
        }
    }

    dispose(): void {

        this.disposed = true;

        if (this.timer) {
            clearTimeout(this.timer);
        }

        this.watchers.forEach(watcher => watcher.dispose());

        this.pending.clear();
    }
}
