import * as vscode from "vscode";
import * as path from "node:path";
import { HistoricalDiagnostics } from "../ui/HistoricalDiagnostics";
import { reviewProposedAnalyses } from "../ui/AnalysisReview";
import type { ProbeOptions, FollowUpStep, AnalysisToolbox, AnalyzerOutput, SemanticReviewResult, DependencyIndex, Decision, DecisionDependency, SemanticReviewJob, HistoricalLocation } from "core" with { "resolution-mode": "import" };

type Cache = Record<string, { snapshotKey: string; status: string; result?: SemanticReviewResult; policyVersion?: number; model?: string }>;
const CACHE_KEY = "devrecall.semanticReview.v1";
// 6: results are followed up before being accepted, so earlier "no conflict" results are reviewed again.
const REVIEW_POLICY_VERSION = 24;

/** Shown to the developer: a conflict, or a changed condition that could not be ruled out. */
const isFinding = (result?: SemanticReviewResult) => result?.status === "POTENTIAL_CONFLICT" || result?.needsReview === true;

/** Readable trace in the Debug Console; generated code is printed as code, not as one JSON line. */
function logFollowUp(step: FollowUpStep): void {
    if (step.question === "(status)") {
        console.log("DevRecall investigation: " + step.outcome);
        return;
    }
    const check = step.check;
    const kind = check?.kind === "rule" ? "RULE WRITTEN BY THE MODEL" : check?.kind === "code" ? "CODE WRITTEN BY THE MODEL" : check?.kind === "tool" ? "approved analysis" : check?.kind ?? "no check";
    console.log("DevRecall investigation [" + kind + "] " + step.question +
        (check?.kind === "code" || check?.kind === "tool" ? "\n  name: " + check.name + "  params: " + JSON.stringify(check.params) : "") +
        (check?.kind === "rule" ? "\n  rule: " + check.code + (check.then ? "\n  after running: " + check.then : "") : "") +
        (check?.kind === "code" ? "\n--- code ---\n" + check.code + "\n--- end ---" : "") +
        "\n  result: " + step.outcome + (step.hint ? "\n  told the model: " + step.hint : ""));
}

export class SemanticVerificationService implements vscode.Disposable {
    private readonly diagnostics = new HistoricalDiagnostics();
    private disposed = false;
    private readonly offered = new Set<string>();

    dispose(): void {
        this.disposed = true;
        this.diagnostics.dispose();
    }
    private readonly indexes = new Map<string,DependencyIndex>();
    constructor(private readonly state: vscode.Memento, private readonly analyzerPath: string) {}

    async captureDependencies(decision: Decision, output: AnalyzerOutput, root: string, file: string,
                               options: { index?: DependencyIndex; verifyFiles?: string[] } = {}): Promise<DecisionDependency[] | undefined> {
        if (!this.enabled(file)) return undefined;
        const { AnalyzerClient, DependencyIndex, eligibleDecision, fileFingerprint } = await import("core");
        if (!eligibleDecision(decision) || !output.analysis.sourceFacts || !output.analyzedContentFingerprint) return undefined;
        let index = options.index;
        let coverage = "reused verified snapshot";
        if (!index) {
            const scan = await new AnalyzerClient(this.analyzerPath).indexProject(root).catch((error: unknown) => {
                console.warn("DevRecall: Could not capture dependency baseline; recording intent without cross-file baseline.",error);
                return undefined;
            });
            if (!scan) return undefined;
            index = new DependencyIndex(root,scan.sources);
            index.update({...output.analysis.sourceFacts, contentFingerprint:output.analyzedContentFingerprint});
            coverage = scan.sources.length + " files; skipped: " + scan.skipped + " truncated: " + scan.truncated;
        }
        const snapshots = [...index.captureData(decision), ...index.capture(file,decision.source.symbol), ...index.captureConstants(file,decision.source.symbol)];
        const linked = (options.verifyFiles ?? []).map(f => vscode.Uri.joinPath(vscode.Uri.file(root),f).fsPath);
        for (const source of new Set([file,...snapshots.map(d => vscode.Uri.joinPath(vscode.Uri.file(root),d.file).fsPath),...linked])) {
            if (await fileFingerprint(source) !== index.contentFingerprint(source)) {
                throw new Error("Dependency source changed while capturing the decision.");
            }
        }
        console.log("DevRecall: Captured",snapshots.length,"candidate dependency snapshot(s).","Index coverage:",coverage);
        return snapshots;
    }

    /**
     * Project index for agentic discovery. Independent of the semantic-verification
     * setting; shares the cache so both features see one index per root. Only the
     * saved file is refreshed per review, so linked files may be as old as the last scan.
     */
    async projectIndex(root: string): Promise<DependencyIndex | undefined> {
        const cached = this.indexes.get(root);
        if (cached || this.disposed) { return cached; }
        const { AnalyzerClient, DependencyIndex } = await import("core");
        try {
            const scan = await new AnalyzerClient(this.analyzerPath).indexProject(root);
            const index = new DependencyIndex(root, scan.sources);
            this.indexes.set(root, index);
            console.log("DevRecall: Dependency index initialized for discovery:", scan.sources.length, "files; skipped:", scan.skipped, "truncated:", scan.truncated);
            return index;
        } catch (error) {
            console.warn("DevRecall: Project index unavailable; agentic discovery disabled for this save.", error);
            return undefined;
        }
    }

    /** What discovery needs to run methods and model-written functions, as historical verification does. */
    async discoveryProbe(root: string, index: DependencyIndex): Promise<ProbeOptions> {
        const { AnalysisToolbox, setAnalysisWorker } = await import("core");
        setAnalysisWorker(path.join(__dirname,"analysisWorker.js"));
        return {
            toolbox: new AnalysisToolbox(root),
            conflicting: this.conflicting(),
            isCurrent: file => this.verifyCurrent(root,index,[file]),
            onStep: step => console.log("DevRecall discovery [" + step.method.split(".").pop() + "] " + step.question +
                (step.code ? "\n  params: " + JSON.stringify(step.params) + "\n--- code ---\n" + step.code + "\n--- end ---" : "") + "\n  result: " + step.outcome)
        };
    }

    /** Decisions whose last review reported a possible conflict, or with `established` only those that were not left open. */
    conflicting(established = false): Set<string> {
        return new Set(Object.values(this.state.get<Cache>(CACHE_KEY, {})).flatMap(entry => isFinding(entry.result) && (!established || entry.result!.status === "POTENTIAL_CONFLICT") ? [entry.result!.decisionId] : []));
    }

    /** Cached index, if any; never scans. For display-time checks only. */
    cachedIndex(root: string): DependencyIndex | undefined {
        return this.indexes.get(root);
    }

    private isDirty(file: string): boolean {
        return vscode.workspace.textDocuments.some(doc =>
            doc.uri.scheme === "file" && path.resolve(doc.uri.fsPath) === path.resolve(file) && doc.isDirty);
    }

    /**
     * Make one linked file's index entry current: unchanged files pass, changed files are
     * re-analyzed and merged. Unsaved or unreadable files are not trusted as evidence.
     */
    async ensureCurrent(root: string, index: DependencyIndex, file: string): Promise<boolean> {
        const absolute = path.resolve(root, file);
        if (this.disposed || this.isDirty(absolute)) { return false; }
        const { AnalyzerClient, fileFingerprint } = await import("core");
        try {
            if (await fileFingerprint(absolute) === index.contentFingerprint(file)) { return true; }
            const fresh = await new AnalyzerClient(this.analyzerPath).analyze(absolute, root);
            if (!fresh.analysis.sourceFacts || !fresh.analyzedContentFingerprint) { return false; }
            index.update({...fresh.analysis.sourceFacts, contentFingerprint: fresh.analyzedContentFingerprint});
            return true;
        } catch (error) {
            console.warn("DevRecall: Could not refresh linked file; excluded from agent evidence.", file, error);
            return false;
        }
    }

    /** A new project snapshot from disk, merged with the just-analyzed saved file. */
    async freshIndex(output: AnalyzerOutput, root: string): Promise<DependencyIndex | undefined> {
        if (!output.analysis.sourceFacts || !output.analyzedContentFingerprint) { return undefined; }
        const { AnalyzerClient, DependencyIndex } = await import("core");
        try {
            const scan = await new AnalyzerClient(this.analyzerPath).indexProject(root);
            const index = new DependencyIndex(root, scan.sources);
            index.update({...output.analysis.sourceFacts, contentFingerprint: output.analyzedContentFingerprint});
            return index;
        } catch (error) {
            console.warn("DevRecall: Could not build a fresh project snapshot.", error);
            return undefined;
        }
    }

    /** True when every file still matches the snapshot the index was built from. */
    async verifyCurrent(root: string, index: DependencyIndex, files: string[]): Promise<boolean> {
        const { fileFingerprint } = await import("core");
        try {
            for (const file of new Set(files)) {
                const absolute = path.resolve(root, file);
                if (this.isDirty(absolute) || await fileFingerprint(absolute) !== index.contentFingerprint(file)) { return false; }
            }
            return true;
        } catch {
            return false;
        }
    }

    private enabled(file: string): boolean {
        return !this.disposed && vscode.workspace.isTrusted &&
            process.env.AI_PROVIDER?.toLowerCase() === "ollama" &&
            vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(file))
                .get<boolean>("experimentalSemanticVerification", false);
    }

    async process(output: AnalyzerOutput, root: string, file: string, superseded: () => boolean): Promise<void> {
        if (!this.enabled(file) || !output.analyzedContentFingerprint) {
            return;
        }
        const { AIProviderFactory, SemanticReviewService, AnalysisToolbox, setAnalysisWorker, planSemanticReviews,
            fileFingerprint, DecisionStore, semanticDecisionKey, AnalyzerClient, DependencyIndex, eligibleDecision, planDependencyReviews, partitionSemanticReviews, locateHistoricalMethod } = await import("core");
        const local = AIProviderFactory.createLocalDiscovery();
        if (!local) {
            return;
        }
        const dirty = (source: string) => vscode.workspace.textDocuments.some(doc =>
            doc.uri.scheme === "file" && path.resolve(doc.uri.fsPath) === path.resolve(source) && doc.isDirty);
        const isCurrent = async () => {
            try {
                return !superseded() && this.enabled(file) && !dirty(file) &&
                    await fileFingerprint(file) === output.analyzedContentFingerprint;
            } catch {
                return false;
            }
        };
        if (!await isCurrent()) {
            return;
        }
        const memory = await new DecisionStore(root).load();
        const plan = planSemanticReviews({ ...output, memory }, root, file);
        let index = this.indexes.get(root);
        if (output.analysis.sourceFacts) {
            try {
                if (!index && memory.decisions.some(eligibleDecision)) {
                    const scan = await new AnalyzerClient(this.analyzerPath).indexProject(root);
                    index = new DependencyIndex(root,scan.sources);
                    this.indexes.set(root,index);
                    console.log("DevRecall: Dependency index initialized:",scan.sources.length,"files; skipped:",scan.skipped,"truncated:",scan.truncated);
                }
                if (index && await isCurrent()) {
                    index.update({...output.analysis.sourceFacts,contentFingerprint:output.analyzedContentFingerprint});
                    const related = planDependencyReviews({...output,memory},index,file);
                    plan.jobs.push(...related.jobs);
                    plan.unchanged.push(...related.unchanged);
                    plan.unavailable.push(...related.unavailable);
                    console.log("DevRecall: Affected remembered decisions:", [...index.affected(file)]);
                }
            } catch (error) {
                console.warn("DevRecall: Dependency index unavailable; direct-file review remains available.",error);
                index = undefined;
                this.indexes.delete(root);
            }
        }
        const contextCurrent = async (files: string[] = []) => {
            try {
                for (const f of files) {
                    if (!index || dirty(path.resolve(root,f)) || await fileFingerprint(path.resolve(root,f)) !== index.contentFingerprint(f)) {
                        return false;
                    }
                }
                return true;
            } catch {
                return false;
            }
        };
        if (!await isCurrent()) {
            return;
        }
        const model = process.env.OLLAMA_MODEL ?? "llama3.1:8b";
        const cache = { ...this.state.get<Cache>(CACHE_KEY, {}) };
        let changedCache = false;
        const mark = (key: string, snapshotKey: string, status: string, result?: SemanticReviewResult) => {
            delete cache[key];
            cache[key] = {snapshotKey,status,policyVersion:REVIEW_POLICY_VERSION,model,...(isFinding(result) ? {result} : {})};
            changedCache = true;
        };
        this.diagnostics.reconcile(file,new Set(plan.jobs.map(job => job.key)));
        for (const item of plan.unchanged) {
            this.diagnostics.remove(item.key);
            if (cache[item.key]?.snapshotKey !== item.snapshotKey) {
                // Returning to the original implementation resets the warning episode.
                mark(item.key,item.snapshotKey,"UNCHANGED");
            }
        }
        for (const item of plan.unavailable) {
            this.diagnostics.remove(item.key);
            if (cache[item.key]?.snapshotKey === item.snapshotKey) {
                continue;
            }
            if (!await isCurrent()) {
                return;
            }
            console.warn("DevRecall: Historical intent cannot be checked.", item.decision.id, item.reason);
            vscode.window.showWarningMessage(
                "DevRecall: Historical intent could not be checked: " + item.decision.title
            );
            mark(item.key,item.snapshotKey,"UNKNOWN");
        }

        // A shown warning outlives a confirmation: that only adds evidence to the decision.
        const jobCurrent = async (job: SemanticReviewJob, shown = false) => {
            if (!await isCurrent() || dirty(path.resolve(root,"decisions.json")) || !await contextCurrent(job.contextFiles)) return false;
            const latest = await new DecisionStore(root).load();
            const remembered = latest.decisions.find(d => d.id === job.decision.id);
            return Boolean(remembered && (shown ? remembered.status === job.decision.status && remembered.requirement === job.decision.requirement
                : semanticDecisionKey(remembered) === semanticDecisionKey(job.decision)));
        };
        const showDiagnostic = async (job: SemanticReviewJob, result: SemanticReviewResult) => {
            const location = locateHistoricalMethod(output.analysis.sourceFacts,root,file,job);
            if (!location) return false;
            const original = index?.method(job.decision.source.file,job.decision.source.symbol);
            const anchor: HistoricalLocation | undefined = job.relatedContext && original &&
                Number.isInteger(original.method.lineNumber) && original.method.lineNumber > 0
                ? {file:path.resolve(root,original.file),symbol:original.method.symbol,lineNumber:original.method.lineNumber}
                : undefined;
            return this.diagnostics.publish(root,job,result,location,anchor,() => jobCurrent(job,true));
        };
        // Set by the "test generated analysis" launch configuration: review every save, and always investigate.
        const testing = process.env.DEVRECALL_TEST_INVESTIGATION === "1";
        const pending: SemanticReviewJob[] = [];
        let reused = 0;
        for (const job of plan.jobs) {
            if (!await isCurrent()) break;
            const cached = cache[job.key];
            const cacheMatches = !testing && cached?.snapshotKey === job.snapshotKey &&
                cached.policyVersion === REVIEW_POLICY_VERSION && cached.model === model;
            if (cached && cacheMatches && cached.status !== "POTENTIAL_CONFLICT" && !isFinding(cached.result)) {
                reused++;
                this.diagnostics.remove(job.key);
                continue;
            }
            // Restore the warning at the *current* declaration line without another
            // model call or popup. Old cache entries lack evidence and must be reviewed.
            if (cached && cacheMatches && cached.result && isFinding(cached.result) &&
                cached.result.decisionId === job.decision.id) {
                if (await jobCurrent(job)) {
                    const shown = await showDiagnostic(job,cached.result);
                    if (!shown) this.diagnostics.remove(job.key);
                } else {
                    this.diagnostics.remove(job.key);
                }
                reused++;
                continue;
            }
            this.diagnostics.remove(job.key);
            pending.push(job);
        }
        console.log("DevRecall: Historical review plan:", {
            model, pending:pending.length, reused, unchanged:plan.unchanged.length,
            unavailable:plan.unavailable.length
        });
        if (pending.length > 0) {
            console.log("DevRecall: Historical semantic review of", pending.length, "remembered requirement(s).");
        }
        const linkedIndex = index;
        setAnalysisWorker(path.join(__dirname,"analysisWorker.js"));
        const toolbox = new AnalysisToolbox(root);
        const reviewer = new SemanticReviewService(local,{
            toolbox,
            ...(linkedIndex ? {index:linkedIndex,isFresh:(linked: string) => this.ensureCurrent(root,linkedIndex,linked),
                // Project-wide analyses skip stale files; re-analyzing each one would stall the save.
                isCurrent:(other: string) => this.verifyCurrent(root,linkedIndex,[other])} : {}),
            requireAnalysis:testing,
            onStep:logFollowUp
        });
        const batches = partitionSemanticReviews(pending);
        let completed = 0;
        for (const [i,batch] of batches.entries()) {
            if (!await isCurrent()) {
                break;
            }
            const ready: SemanticReviewJob[] = [];
            for (const job of batch) {
                if (await jobCurrent(job)) {
                    ready.push(job);
                } else {
                    console.log("DevRecall: Related source snapshot is stale; cross-file review deferred.",job.decision.id);
                }
            }
            if (!ready.length) continue;
            console.log("DevRecall: Historical review batch",i+1,"of",batches.length,ready.map(job => job.decision.id));
            try {
                const outcomes = reviewer.reviewWithRecovery(ready,jobCurrent,(job,reason) => {
                    console.warn("DevRecall: Retrying historical review individually:",job.decision.id,reason);
                });
                for await (const {job,result,failure} of outcomes) {
                    if (!await isCurrent()) break;
                    if (!result) {
                        console.warn("DevRecall: Incomplete historical review (retry on later save):",job.decision.id,failure);
                        continue;
                    }
                    if (!await jobCurrent(job)) {
                        console.log("DevRecall: Source or intent changed during historical review; result discarded.");
                        continue;
                    }
                    console.log("DevRecall: Historical semantic result", JSON.stringify(result,null,2));
                    if (isFinding(result)) {
                        const shown = await showDiagnostic(job,result);
                        if (!await jobCurrent(job)) {
                            this.diagnostics.remove(job.key);
                            continue;
                        }
                        this.present(job,result,shown);
                    } else {
                        this.diagnostics.remove(job.key);
                    }
                    mark(job.key,job.snapshotKey,result.status,result);
                    completed++;
                }
            } catch (error) {
                // Failed batches are not cached as reviewed. A subsequent save can retry them.
                console.error("DevRecall historical semantic provider failed:",error);
            }
        }
        if (pending.length) {
            console.log("DevRecall: Historical reviews completed:",completed,"of",pending.length,
                "Unavailable or superseded reviews are not confirmed.");
        }
        await this.offerProposals(root,toolbox);
        if (changedCache) {
            await this.state.update(CACHE_KEY, Object.fromEntries(Object.entries(cache).slice(-300)));
        }
    }

    /** Tell the developer once per session about each capability that keeps being needed. */
    private async offerProposals(root: string, toolbox: AnalysisToolbox): Promise<void> {
        try {
            const ready = (await toolbox.readyForReview()).filter(need => !this.offered.has(need.id));
            if (!ready.length || this.disposed) { return; }
            ready.forEach(need => this.offered.add(need.id));
            void vscode.window.showInformationMessage(
                "DevRecall wrote an analysis it has needed " + ready[0].count + " times: " + ready[0].need +
                    (ready.length > 1 ? " (and " + (ready.length - 1) + " more)" : ""), "Review"
            ).then(action => {
                if (action === "Review") { void reviewProposedAnalyses(root); }
            });
        } catch (error) {
            console.warn("DevRecall: Proposed analyses could not be read.",error);
        }
    }

    private present(job: SemanticReviewJob, result: SemanticReviewResult, hasDiagnostic: boolean): void {
        const requirement = job.decision.requirement ?? job.decision.reason;
        const baselineNote = result.baselineKind === "legacy-citations-only"
            ? "The original evidence is partial; this is a possible current conflict, not proof of a newly introduced bug."
            : "AI assessment of bounded changed evidence, not a verified violation.";
        const conflict = result.status === "POTENTIAL_CONFLICT";
        const questions = (result.followUp ?? []).map(step => step.question + "\n  " + step.outcome).join("\n");
        const detail = [
            "Remembered requirement: " + requirement,
            (conflict ? "Potential conflict: " : "Needs your review: ") + result.explanation,
            ...(result.change ? ["Computed change: " + result.change] : []),
            "Possible consequence: " + (result.consequence ?? job.decision.consequence),
            ...(questions ? ["Follow-up questions:\n" + questions] : []),
            "Evidence:\n" + result.evidence.map(fact => fact.kind + ": " + fact.text).join("\n"),
            baselineNote
        ].join("\n\n");
        void Promise.resolve(vscode.window.showWarningMessage(
            (conflict ? "DevRecall: Potential historical requirement conflict (AI assessment): "
                : "DevRecall: A condition behind a remembered requirement changed: ") + result.explanation,
            "Review Evidence", ...(hasDiagnostic ? ["Go to Code"] : [])
        )).then(async action => {
            if (action === "Go to Code") {
                await this.diagnostics.reveal(job.key);
            } else if (action === "Review Evidence") {
                await vscode.window.showInformationMessage("DevRecall historical review", {modal:true,detail});
            }
        }).catch((error: unknown) => console.error("DevRecall: Could not display historical evidence.",error));
    }
}
