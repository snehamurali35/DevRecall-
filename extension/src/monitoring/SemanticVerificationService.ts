import * as vscode from "vscode";
import type { AnalyzerOutput, SemanticReviewResult } from "core" with { "resolution-mode": "import" };

type Cache = Record<string, { snapshotKey: string; status: string }>;
const CACHE_KEY = "devrecall.semanticReview.v1";
const MAX_REVIEWS_PER_SAVE = 3;

export class SemanticVerificationService {
    constructor(private readonly state: vscode.Memento) {}

    private enabled(file: string): boolean {
        return vscode.workspace.isTrusted &&
            process.env.AI_PROVIDER?.toLowerCase() === "ollama" &&
            vscode.workspace.getConfiguration("devrecall", vscode.Uri.file(file))
                .get<boolean>("experimentalSemanticVerification", false);
    }

    async process(output: AnalyzerOutput, root: string, file: string, superseded: () => boolean): Promise<void> {
        if (!this.enabled(file) || !output.analyzedContentFingerprint) {
            return;
        }
        const { AIProviderFactory, SemanticReviewService, planSemanticReviews,
            fileFingerprint, DecisionStore, semanticDecisionKey } = await import("core");
        const local = AIProviderFactory.createLocalDiscovery();
        if (!local) {
            return;
        }
        const isCurrent = async () => {
            try {
                return !superseded() && this.enabled(file) &&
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
        const cache = { ...this.state.get<Cache>(CACHE_KEY, {}) };
        let changedCache = false;
        const mark = (key: string, snapshotKey: string, status: string) => {
            delete cache[key];
            cache[key] = {snapshotKey,status};
            changedCache = true;
        };
        for (const item of plan.unchanged) {
            if (cache[item.key]?.snapshotKey !== item.snapshotKey) {
                // Returning to the original implementation resets the warning episode.
                mark(item.key,item.snapshotKey,"UNCHANGED");
            }
        }
        for (const item of plan.unavailable) {
            if (cache[item.key]?.snapshotKey === item.snapshotKey) {
                continue;
            }
            if (!await isCurrent()) {
                return;
            }
            console.warn("DevRecall: Historical intent cannot be checked.", item.decision.id, item.reason);
            vscode.window.showWarningMessage(
                "DevRecall: Historical intent could not be checked (method not found): " + item.decision.title
            );
            mark(item.key,item.snapshotKey,"UNKNOWN");
        }

        const pending = plan.jobs.filter(item => cache[item.key]?.snapshotKey !== item.snapshotKey);
        if (pending.length > 0) {
            console.log("DevRecall: Historical semantic review of", pending.length, "remembered requirement(s).");
        }
        const reviewer = new SemanticReviewService(local);
        for (const job of pending.slice(0,MAX_REVIEWS_PER_SAVE)) {
            if (!await isCurrent()) {
                break;
            }
            let result: SemanticReviewResult;
            try {
                result = await reviewer.review(job);
            } catch (error) {
                // Provider errors are not completed reviews; allow retry on a later save.
                console.error("DevRecall historical semantic provider failed:", error);
                continue;
            }
            if (!await isCurrent()) {
                break;
            }
            const latest = await new DecisionStore(root).load();
            const remembered = latest.decisions.find(d => d.id === job.decision.id);
            if (!remembered || semanticDecisionKey(remembered) !== semanticDecisionKey(job.decision)) {
                continue;
            }
            console.log("DevRecall: Historical semantic result", JSON.stringify(result,null,2));
            if (result.status === "POTENTIAL_CONFLICT") {
                this.present(job.decision.requirement ?? job.decision.reason,result);
            }
            mark(job.key,job.snapshotKey,result.status);
        }
        if (pending.length > MAX_REVIEWS_PER_SAVE) {
            console.log("DevRecall: Additional historical intents remain unreviewed; budget per save:", MAX_REVIEWS_PER_SAVE);
        }
        if (changedCache) {
            await this.state.update(CACHE_KEY, Object.fromEntries(Object.entries(cache).slice(-300)));
        }
    }

    private present(requirement: string, result: SemanticReviewResult): void {
        const baselineNote = result.baselineKind === "legacy-citations-only"
            ? "The original evidence is partial; this is a possible current conflict, not proof of a newly introduced bug."
            : "AI assessment of bounded changed evidence, not a verified violation.";
        const detail = [
            "Remembered requirement: " + requirement,
            "Potential conflict: " + result.explanation,
            "Possible consequence: " + result.consequence,
            "Evidence:\n" + result.evidence.map(fact => fact.kind + ": " + fact.text).join("\n"),
            baselineNote
        ].join("\n\n");
        void Promise.resolve(vscode.window.showWarningMessage(
            "DevRecall: Potential historical requirement conflict (AI assessment): " + result.explanation,
            "Review Evidence"
        )).then(async action => {
            if (action === "Review Evidence") {
                await vscode.window.showInformationMessage("DevRecall historical review", {modal:true,detail});
            }
        }).catch((error: unknown) => console.error("DevRecall: Could not display historical evidence.",error));
    }
}
