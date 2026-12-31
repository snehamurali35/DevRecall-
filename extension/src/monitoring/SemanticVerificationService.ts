import * as vscode from "vscode";
import { closeEvidence, headline, openDecision, pickIntent, showEvidence } from "../ui/EvidencePanel";
import * as path from "node:path";
import { HistoricalDiagnostics } from "../ui/HistoricalDiagnostics";
import { reviewProposedAnalyses } from "../ui/AnalysisReview";
import type { ProbeOptions, FollowUpStep, AnalysisToolbox, AnalyzerOutput, SemanticReviewResult, DependencyIndex, Decision, DecisionDependency, SemanticReviewJob, HistoricalLocation } from "core" with { "resolution-mode": "import" };

type Cache = Record<string, { snapshotKey: string; status: string; result?: SemanticReviewResult; policyVersion?: number; model?: string }>;
const CACHE_KEY = "devrecall.semanticReview.v1";
// 6: results are followed up before being accepted, so earlier "no conflict" results are reviewed again.
const REVIEW_POLICY_VERSION = 29;

/** Shown to the developer: a conflict, or a changed condition that could not be ruled out. */
const isFinding = (result?: SemanticReviewResult) => result?.status === "POTENTIAL_CONFLICT" || result?.needsReview === true;

interface OpenWarning { job: SemanticReviewJob; result: SemanticReviewResult; root: string; file: string; symbol: string; current: () => Promise<boolean>; confirmed?: boolean }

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
    /** Notes shown in this session. */
    private readonly noted = new Set<string>();
    /** Warnings the developer has not settled, by job key. While one is open, nothing else is asked about the changed method. */
    private readonly open = new Map<string, OpenWarning>();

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

    /** Clear rules of the code are saved without a question. They only ever lead to a note. */
    async recordFacts(root: string, facts: Decision[]): Promise<void> {
        if (!facts.length) { return; }
        const { DecisionStore } = await import("core");
        await new DecisionStore(root).update(decisions => [...decisions, ...facts]);
        console.log("DevRecall: Read from the code and recorded, not confirmed:", facts.map(fact => fact.requirement));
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

    async process(output: AnalyzerOutput, root: string, file: string, superseded: () => boolean, report: (message: string) => void = () => {}): Promise<void> {
        if (!this.enabled(file) || !output.analyzedContentFingerprint) {
            return;
        }
        const { AIProviderFactory, SemanticReviewService, AnalysisToolbox, setAnalysisWorker, planSemanticReviews,
            fileFingerprint, DecisionStore, semanticDecisionKey, AnalyzerClient, DependencyIndex, eligibleDecision, planDependencyReviews, accessChanged, linkedOnly, outsideTheChange, reviewedMethod, partitionSemanticReviews, locateHistoricalMethod, reviewChecks } = await import("core");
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
        const previous = index?.source(file);
        if (output.analysis.sourceFacts) {
            try {
                if (!index && memory.decisions.some(d => eligibleDecision(d) || d.check)) {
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
        // What the saved checks show in the code is certain. The model only gets what they leave open.
        let checked: Awaited<ReturnType<typeof reviewChecks>> | undefined;
        if (index && await isCurrent()) {
            try {
                checked = await reviewChecks(plan,memory.decisions,index,root,file,local,previous);
                if (!await isCurrent()) { return; }
                if (checked.update) { await new DecisionStore(root).update(checked.update); }
                for (const note of checked.notes.filter(text => !this.noted.has(text))) {
                    this.noted.add(note);
                    void vscode.window.showInformationMessage("DevRecall: " + note);
                }
            } catch (error) {
                console.warn("DevRecall: Saved checks could not be looked up; the usual review remains available.",error);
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
        const active = new Set(plan.jobs.map(job => job.key));
        this.diagnostics.reconcile(file,active);
        for (const [key,warning] of this.open) {
            if (warning.file === path.resolve(file) && !active.has(key)) this.open.delete(key);
            else if (checked?.settled.has(warning.job.decision.id) && !active.has(key)) this.close(key);
        }
        for (const [key,entry] of Object.entries(cache)) {
            if (entry.result && checked?.settled.has(entry.result.decisionId) && !active.has(key)) { delete cache[key]; changedCache = true; }
        }
        this.onWarnings();
        for (const item of plan.unchanged) {
            this.close(item.key);
            if (cache[item.key]?.snapshotKey !== item.snapshotKey) {
                // Returning to the original implementation resets the warning episode.
                mark(item.key,item.snapshotKey,"UNCHANGED");
            }
        }
        for (const item of plan.unavailable) {
            this.close(item.key);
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
            this.open.set(job.key,{job,result,root,file:path.resolve(file),symbol:reviewedMethod(job).symbol,current:() => jobCurrent(job,true)});
            this.onWarnings();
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
        const outside = testing ? new Map<SemanticReviewJob, SemanticReviewJob>() : outsideTheChange(plan.jobs.filter(job => !checked?.broken.has(job.key)));
        // The effect on the other method is real, so the warning about this change names it.
        for (const [job,about] of outside) {
            const key = linkedOnly(job);
            if (key && accessChanged(job,key)) { about.alsoAffects = [...new Set([...about.alsoAffects ?? [],job.decision.source.symbol.replace(/\(.*$/,"").replace(/^.*\.(?=[\w$]+#)/,"") + " uses " + key.replace(/^.*\.(?=[\w$]+#)/,"") + " too"])]; }
        }
        let reused = 0;
        for (const job of plan.jobs) {
            if (!await isCurrent()) break;
            const about = outside.get(job);
            if (about) {
                console.log("DevRecall: Not reviewed:", job.decision.id, about === job ? "- what it decides is unchanged." : "- the change is about what " + about.decision.id + " decides.");
                this.close(job.key);
                mark(job.key,job.snapshotKey,"NOT_CONCERNED");
                continue;
            }
            const cached = cache[job.key];
            const cacheMatches = !testing && cached?.snapshotKey === job.snapshotKey &&
                cached.policyVersion === REVIEW_POLICY_VERSION && cached.model === model;
            if (cached && cacheMatches && cached.status !== "POTENTIAL_CONFLICT" && !isFinding(cached.result)) {
                reused++;
                this.close(job.key);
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
                    this.close(job.key);
                }
                reused++;
                continue;
            }
            this.close(job.key);
            const found = checked?.broken.get(job.key);
            if (found) {
                console.log("DevRecall: Read from the code:", JSON.stringify(found,null,2));
                if (!await jobCurrent(job)) { continue; }
                await showDiagnostic(job,found);
                this.present(job,found);
                mark(job.key,job.snapshotKey,found.status,found);
                continue;
            }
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
        let completed = 0, failed = 0;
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
            report(`checking earlier decisions (${batches.slice(0,i).flat().length} of ${pending.length} done)`);
            console.log("DevRecall: Historical review batch",i+1,"of",batches.length,ready.map(job => job.decision.id));
            try {
                const outcomes = reviewer.reviewWithRecovery(ready,jobCurrent,(job,reason) => {
                    console.warn("DevRecall: Retrying historical review individually:",job.decision.id,reason);
                });
                for await (const {job,result,failure} of outcomes) {
                    if (!await isCurrent()) break;
                    if (!result) {
                        console.warn("DevRecall: Incomplete historical review (retry on later save):",job.decision.id,failure);
                        if (!/superseded/.test(failure ?? "")) { failed++; }
                        continue;
                    }
                    if (!await jobCurrent(job)) {
                        console.log("DevRecall: Source or intent changed during historical review; result discarded.");
                        continue;
                    }
                    console.log("DevRecall: Historical semantic result", JSON.stringify(result,null,2));
                    if (isFinding(result)) {
                        await showDiagnostic(job,result);
                        if (!await jobCurrent(job)) {
                            this.close(job.key);
                            continue;
                        }
                        this.present(job,result);
                    } else {
                        this.close(job.key);
                    }
                    mark(job.key,job.snapshotKey,result.status,result);
                    completed++;
                }
            } catch (error) {
                // Failed batches are not cached as reviewed. A subsequent save can retry them.
                console.error("DevRecall historical semantic provider failed:",error);
                failed += ready.length;
            }
        }
        if (failed && await isCurrent()) {
            void vscode.window.showWarningMessage(`DevRecall could not check ${failed} of ${pending.length} earlier decision(s), for example because the local model took too long. They are checked again at the next change you save.`);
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

    private present(job: SemanticReviewJob, result: SemanticReviewResult): void {
        const decided = (job.decision.requirement ?? job.decision.reason).replace(/\s*Reason: .*$/s,"").replace(/\.$/,"");
        void Promise.resolve(vscode.window.showWarningMessage(
            `DevRecall: This ${result.status === "POTENTIAL_CONFLICT" ? "goes" : "may go"} against your decision "${decided.length > 160 ? decided.slice(0,160) + "…" : decided}". ${headline(job,result)}.`,
            "Fix the code", "Change the decision", "Review Evidence"
        )).then(async action => {
            if (action === "Fix the code") {
                await this.fixCode(job.key);
            } else if (action === "Change the decision") {
                await this.changeDecision(job.key);
            } else if (action === "Review Evidence") {
                this.review(job.key);
            }
        }).catch((error: unknown) => console.error("DevRecall: Could not handle the choice about a warning.",error));
    }

    /** Called whenever a warning is opened or settled. */
    onWarnings: () => void = () => {};

    /** Called with the changed file when a decision was replaced, which happens without a save. */
    onDecisionChanged: (file: string) => void = () => {};

    /** Warnings that wait for a choice, for the entry in the status bar. */
    warnings(): { id: string; text: string }[] {
        return [...this.open.values()].map(({ job, result }) => ({ id: job.decision.id, text: headline(job,result) }));
    }

    /** Methods whose change goes against a decision, until the developer fixed the code or changed the decision. */
    openMethods(): Set<string> {
        return new Set([...this.open.values()].map(warning => warning.symbol));
    }

    /** The evidence of an open warning, also from its entry in Problems. */
    review(decisionIdOrKey: string): void {
        const warning = this.open.get(decisionIdOrKey) ?? [...this.open.values()].find(item => item.job.decision.id === decisionIdOrKey);
        if (!warning) {
            void vscode.window.showInformationMessage("DevRecall: This warning is no longer current.");
            return;
        }
        const { job, result } = warning;
        showEvidence(job,result,{ fix: () => this.fixCode(job.key), change: () => this.changeDecision(job.key), why: () => openDecision(warning.root,job.decision.id) });
    }

    private close(key: string): void {
        this.diagnostics.remove(key);
        if (this.open.delete(key)) { this.onWarnings(); }
    }

    private async stillOpen(key: string): Promise<OpenWarning | undefined> {
        const warning = this.open.get(key);
        if (warning && await warning.current()) { return warning; }
        void vscode.window.showInformationMessage("DevRecall: The code or the decision has changed since this warning. Save the file to check it again.");
        return undefined;
    }

    /** The earlier decision still counts. The warning stays until the code follows it again. */
    private async fixCode(key: string): Promise<void> {
        const warning = this.open.get(key);
        if (warning && !warning.confirmed && await warning.current()) {
            const { DecisionStore } = await import("core");
            warning.confirmed = true;
            await new DecisionStore(warning.root).confirmAgain(warning.job.decision.id,new Date().toISOString().slice(0,10) + `, when ${headline(warning.job,warning.result)}`);
        }
        await this.diagnostics.reveal(key);
    }

    /** The code stays. The model proposes what applies from now on, and the selected intent replaces the earlier decision. */
    private async changeDecision(key: string): Promise<void> {
        const warning = await this.stillOpen(key);
        if (!warning) { return; }
        const { AIProviderFactory, AnalyzerClient, DecisionStore, proposeIntents, changedDecision, linkDependencies, reviewedMethod } = await import("core");
        const { job, result, root } = warning, { decision } = job, local = AIProviderFactory.createLocalDiscovery();
        if (!local) { return; }
        const source = path.resolve(root,decision.source.file), store = new DecisionStore(root);
        try {
            const proposed = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "DevRecall: Preparing new intents for this decision..." }, async () => {
                const analyzer = new AnalyzerClient(this.analyzerPath), output = await analyzer.analyze(source,root), changed = path.resolve(root,reviewedMethod(job).file);
                const linked = changed === source ? undefined : await analyzer.analyze(changed,root);
                const others = (await store.load()).decisions.filter(d => d.status === "accepted" && d.id !== decision.id && d.source.symbol === decision.source.symbol).map(d => d.requirement ?? d.reason);
                return { output, intents: await proposeIntents(local,job,result,[output,linked].flatMap(item => item?.analysis.sourceFacts?.code ?? []),others) };
            });
            if (!proposed.intents.length) {
                const again = await vscode.window.showWarningMessage("DevRecall: The local model proposed no usable intent. Nothing was saved and the warning stays open.","Try Again");
                if (again) { await this.changeDecision(key); }
                return;
            }
            const picked = await pickIntent(job,proposed.intents);
            // Without a selection the warning keeps its entry in Problems, and with it both choices.
            if (!picked || !await this.stillOpen(key)) { return; }
            const next = changedDecision(job,result,picked,proposed.output.analysis,root,proposed.intents);
            const dependencies = await this.captureDependencies(next,proposed.output,root,source);
            if (dependencies) { next.dependencies = dependencies; linkDependencies(next); }
            if (!await this.stillOpen(key)) { return; }
            await store.replace(next,decision.id);
            console.log("DevRecall: Decision changed:",JSON.stringify(next,null,2));
            this.close(key);
            closeEvidence(decision.id);
            this.onDecisionChanged(path.resolve(root,reviewedMethod(job).file));
            void vscode.window.showInformationMessage("DevRecall: Saved. Later changes are checked against: " + next.requirement);
        } catch (error) {
            console.error("DevRecall: The decision could not be changed.",error);
            void vscode.window.showWarningMessage("DevRecall: The decision was not changed. " + String(error).slice(0,200));
        }
    }
}
