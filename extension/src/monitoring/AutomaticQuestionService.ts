import * as vscode from "vscode";

import type {
    AnalyzerOutput,
    GeneratedQuestion,
    LogicDecision,
    SourceFacts
} from "core" with { "resolution-mode": "import" };
import * as path from "node:path";
import { SemanticVerificationService } from "./SemanticVerificationService";
/** The first save of a large file would otherwise keep the local model busy for a long time. The rest follows on later saves. */
const MAX_METHODS_PER_SAVE = 4;

export class AutomaticQuestionService {

    private readonly lastEvidence =
        new Map<string, string>();

    private readonly pendingQuestions =
        new Map<string, GeneratedQuestion[]>();

    /** Decisions that were found in a file and not asked about yet, by method, with the version of the code they were found in. */
    private readonly openDecisions = new Map<string, Map<string, { print: string; decisions: LogicDecision[] }>>();
    private readonly askOpen = new Set<string>();

    /** What is still open in a file, as the list shows it. */
    async openTopics(sourceFile: string): Promise<string[]> {
        const { topicOf } = await import("core");
        return [...this.openDecisions.get(path.resolve(sourceFile))?.values() ?? []].flatMap(({ decisions }) => decisions.map(topicOf));
    }

    /** Files with decisions that are still open. */
    open(): { file: string; count: number }[] {
        return [...this.openDecisions].map(([file, methods]) => ({ file, count: [...methods.values()].reduce((sum, { decisions }) => sum + decisions.length, 0) })).filter(({ count }) => count > 0);
    }

    keepOpen(sourceFile: string, symbol: string, print: string, decisions: LogicDecision[]): void {
        const key = path.resolve(sourceFile), methods = this.openDecisions.get(key) ?? new Map<string, { print: string; decisions: LogicDecision[] }>();
        this.openDecisions.set(key, methods);
        if (decisions.length) {methods.set(symbol, { print, decisions });} else {methods.delete(symbol);}
        this.onPending();
    }

    /** The next review of this file asks about the open decisions. */
    requestOpen(sourceFile: string): void {
        this.askOpen.add(path.resolve(sourceFile));
    }

    /** Called whenever the questions that wait for an answer change. */
    onPending: () => void = () => {};

    /** Files with questions that wait for an answer. */
    waiting(): { file: string; count: number }[] {
        return [...this.pendingQuestions].map(([file, questions]) => ({ file, count: questions.length }));
    }

    /** Questions stay here until they are answered: closing a message or a list, or opening another file, loses nothing. */
    keep(sourceFile: string, questions: GeneratedQuestion[]): void {
        const key = path.resolve(sourceFile);
        if (questions.length) {this.pendingQuestions.set(key, questions);} else {this.pendingQuestions.delete(key);}
        this.onPending();
    }

    settle(sourceFile: string, question: GeneratedQuestion): void {
        this.keep(sourceFile, (this.pendingQuestions.get(path.resolve(sourceFile)) ?? []).filter(other => other !== question));
    }

    /** Per file: the version discovery last asked about, and the methods it finished, by fingerprint. */
    private readonly discovered = new Map<string, { before?: SourceFacts; asked: Map<string, string>; waited: Set<string>; retried: Set<string> }>();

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
                    // Local reviews take minutes; without a sign in the status bar that looks like nothing is happening.
                    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "DevRecall" },
                        progress => this.process(job.result, job.projectRoot, job.sourceFile, message => progress.report({ message })));
                } catch (error) {
                    console.error("DevRecall automatic question generation failed:", key, error);
                    void vscode.window.showWarningMessage(`DevRecall could not prepare questions for ${path.basename(key)}: ${String(error).slice(0, 200)} Change and save the file to try again.`);
                }
            }
        } finally {
            this.generating = false;
        }
    }

    async process(
        result: AnalyzerOutput,
        projectRoot: string,
        sourceFile: string,
        report: (message: string) => void = () => {}
    ): Promise<void> {

        // Initially restrict background AI to local Ollama.
        if (process.env.AI_PROVIDER?.toLowerCase() !== "ollama") {
            return;
        }

        // Reviewing remembered intent puts the saved version into the index, so keep the earlier one first.
        const discovery = this.discovered.get(sourceFile) ??
            { before: this.semanticVerification.cachedIndex(projectRoot)?.source(sourceFile), asked: new Map<string, string>(), waited: new Set<string>(), retried: new Set<string>() };
        this.discovered.set(sourceFile, discovery);

        // Run remembered intent review first even when there are zero new detections.
        // Keep it on the same serial local-AI queue, separate from deterministic verification.
        try {
            await this.semanticVerification.process(result, projectRoot, sourceFile,
                () => this.queued.has(sourceFile), report);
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
            isQuestionCurrent,
            discoveryFingerprint,
            reviewSignature
        } = await import("core");
        const enabled = vscode.workspace.isTrusted &&
            vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(sourceFile))
                .get<boolean>("experimentalDiscovery", false);
        if (result.analysis.detections.length === 0 && !(enabled && discoveryEligible(result))) {
            this.keep(sourceFile, []);
            this.lastEvidence.delete(sourceFile);
            return;
        }

        const signature = reviewSignature(result, enabled, projectRoot, sourceFile);

        // Do not repeatedly generate questions for identical evidence.
        if (this.lastEvidence.get(sourceFile) === signature && !this.askOpen.has(sourceFile)) {
            return;
        }

        const agentic = enabled && vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(sourceFile))
            .get<boolean>("experimentalAgenticDiscovery", false);

        const fingerprints = new Map((result.analysis.sourceFacts?.methods ?? []).map(method => [method.symbol, discoveryFingerprint(method)]));

        // What was found in another version of the method may no longer be true.
        const kept = this.openDecisions.get(sourceFile) ?? new Map<string, { print: string; decisions: LogicDecision[] }>();
        this.openDecisions.set(sourceFile, kept);
        for (const [symbol, { print }] of kept) {if (fingerprints.get(symbol) !== print) {kept.delete(symbol);}}
        this.onPending();
        const reopened = agentic && this.askOpen.delete(sourceFile) && kept.size ? new Map([...kept].map(([symbol, { decisions }]) => [symbol, decisions])) : undefined;

        // The warning asks what applies there: fix the code or change the decision. Other questions about that method wait.
        const undecided = this.semanticVerification.openMethods();
        // Changed back to the version that was asked about: nothing waits any more.
        for (const symbol of discovery.waited) {
            if (!undecided.has(symbol) && discovery.asked.get(symbol) === fingerprints.get(symbol)) {discovery.waited.delete(symbol);}
        }
        // Discard questions generated for the old implementation. Methods that did not change are not asked about
        // again, so their unanswered questions stay.
        const unanswered = agentic ? (this.pendingQuestions.get(sourceFile) ?? [])
            .filter(question => question.discoveryOrigin === "ai-discovered" && isQuestionCurrent(question, result) &&
                discovery.asked.get(question.detection.symbol) === fingerprints.get(question.detection.symbol)) : [];
        this.keep(sourceFile, unanswered);

        const loader =
            new KnowledgeLoader(this.knowledgePath);

        const provider =
            AIProviderFactory.create();

        const index = agentic ? await this.semanticVerification.projectIndex(projectRoot) : undefined;

        // Asked again at the next save, once, when only the form of the answers was wrong.
        let again = false;
        const generator =
            new ReviewService(provider, loader,
                enabled ? AIProviderFactory.createLocalDiscovery() : undefined,
                index ? {
                    index,
                    maxSteps: 3,
                    isFresh: file => this.semanticVerification.ensureCurrent(projectRoot, index, file),
                    onStep: step => console.log("DevRecall agent step:", JSON.stringify(step)),
                    probe: {
                        ...await this.semanticVerification.discoveryProbe(projectRoot, index),
                        before: discovery.before,
                        maxMethods: MAX_METHODS_PER_SAVE,
                        ...(reopened ? { open: reopened } : {}),
                        onOpen: (symbol, decisions) => this.keepOpen(sourceFile, symbol, fingerprints.get(symbol)!, decisions),
                        only: reopened ? new Set([...reopened.keys()].filter(symbol => !undecided.has(symbol))) : new Set([...fingerprints].filter(([symbol, print]) => discovery.asked.get(symbol) !== print && !undecided.has(symbol)).map(([symbol]) => symbol)),
                        waited: discovery.waited,
                        superseded: () => this.queued.has(sourceFile),
                        checked: true,
                        onFacts: facts => this.semanticVerification.recordFacts(projectRoot, facts),
                        onAsked: symbol => { discovery.asked.set(symbol, fingerprints.get(symbol)!); discovery.waited.delete(symbol); },
                        onRefused: symbol => {
                            const print = fingerprints.get(symbol)!;
                            if (discovery.retried.has(print)) { discovery.asked.set(symbol, print); } else { discovery.retried.add(print); again = true; }
                        }
                    }
                } : undefined);

        report("preparing questions");
        const generated = (await generator.generate(
            result,
            projectRoot
        )).filter(question => question.discoveryOrigin !== "ai-discovered" || !undecided.has(question.detection.symbol));
        // Some of the earlier ones may have been answered in the meantime.
        const questions = [...generated, ...this.pendingQuestions.get(sourceFile) ?? []];

        // A newer saved snapshot was received while the model was working.
        // Let the queued job handle it instead of presenting stale questions.
        if (this.queued.has(sourceFile)) {
            // That job skips the methods already handled here, so keep what was found for them.
            if (agentic) {this.keep(sourceFile, questions);}
            return;
        }

        if (again) { this.lastEvidence.delete(sourceFile); } else { this.lastEvidence.set(sourceFile, signature); }
        if (result.analysis.sourceFacts) {
            // While a warning is open nothing is asked about that method, and one save asks about a few methods at most.
            // The version from before stays for those, so that what is new there is asked about later.
            const { before } = discovery, held = [...fingerprints].filter(([symbol, print]) => undecided.has(symbol) || discovery.asked.has(symbol) && discovery.asked.get(symbol) !== print).map(([symbol]) => symbol), kept = before?.methods.filter(method => held.includes(method.symbol)) ?? [];
            held.filter(symbol => undecided.has(symbol)).forEach(symbol => discovery.waited.add(symbol));
            discovery.before = { ...result.analysis.sourceFacts, methods: [...result.analysis.sourceFacts.methods.filter(method => !held.includes(method.symbol)), ...kept] };
        }

        this.keep(sourceFile, questions);
        if (generated.length === 0) {
            return;
        }

        console.log(
            "DevRecall automatically generated questions:",
            JSON.stringify(generated, null, 2)
        );

        void Promise.resolve(
            vscode.window.showInformationMessage(
                `DevRecall found ${generated.length} new engineering question(s).`,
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
    
        const { isQuestionCurrent, isQuestionReviewed, investigatedSources } = await import("core");
        // Display-time check uses the cached index only; confirmation re-verifies against a fresh snapshot.
        const cached = this.semanticVerification.cachedIndex(projectRoot);
        const context = cached ? { method: (file: string, symbol: string) => cached.method(file, symbol)?.method } : undefined;
        const enabled = vscode.workspace.isTrusted &&
            process.env.AI_PROVIDER?.toLowerCase() === "ollama" &&
            vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(sourceFile))
                .get<boolean>("experimentalDiscovery", false);
        const current = questions.filter(question =>
            (question.discoveryOrigin !== "ai-discovered" || enabled) &&
            isQuestionCurrent(question, result, investigatedSources(question).length ? context : undefined) &&
            !isQuestionReviewed(question, result, projectRoot)
        );
        this.keep(key, current);
        return current;
    }
}
