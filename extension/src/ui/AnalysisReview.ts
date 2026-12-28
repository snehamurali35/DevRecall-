import * as path from "node:path";
import * as vscode from "vscode";
import type { AnalysisNeed, AnalysisTest } from "core" with { "resolution-mode": "import" };

const commented = (text: string) => text.split(/\r?\n/).map(line => "// " + line).join("\n");

function describe(need: AnalysisNeed, tests: AnalysisTest[]): string {
    const proposal = need.proposal!;
    return [
        commented([
            "Proposed DevRecall analysis: " + proposal.name,
            "Status: " + proposal.status,
            "Needed for: " + need.need,
            "Needed by " + need.count + " change(s), decision(s) " + need.decisionIds.join(", "),
            "Questions: " + need.questions.join(" | "),
            "Parameters in the example: " + JSON.stringify(proposal.params),
            "",
            "Example result: " + proposal.example.expected.answer,
            ...proposal.example.expected.findings.map(finding => "  - " + finding),
            "",
            "Tests:",
            ...tests.map(test => (test.passed ? "  PASS  " : "  FAIL  ") + test.name + " (" + test.detail + ")"),
            "",
            "Written by the local model. It runs in a sandbox with no file, network or process access,",
            "but a mistake in it can still mislead a review. Edit it in devrecall-analyses.json if needed."
        ].join("\n")),
        "",
        proposal.code,
        ""
    ].join("\n");
}

/** Shows each proposal's code and test results; nothing is reused without an explicit approval. */
export async function reviewProposedAnalyses(root: string): Promise<void> {
    const { AnalysisToolbox, codeHash, setAnalysisWorker } = await import("core");
    // Both files are emitted side by side in dist/ by esbuild.js.
    setAnalysisWorker(path.join(__dirname,"analysisWorker.js"));
    const toolbox = new AnalysisToolbox(root);
    try {
        const { needs } = await toolbox.load();
        const items = (await toolbox.reviewable()).sort((a,b) => b.count - a.count).map(need => ({
            label:need.proposal!.name,
            description:(need.proposal!.status === "approved" && need.proposal!.approvedHash !== codeHash(need.proposal!)
                ? "edited since approval" : need.proposal!.status) + ", needed " + need.count + " time(s)",
            detail:need.need,
            need
        }));
        if (!items.length) {
            const open = needs.length ? " " + needs.length + " missing capabilities are recorded without an analysis that other changes could use." : "";
            vscode.window.showInformationMessage("DevRecall: No proposed analyses yet." + open);
            return;
        }
        const picked = await vscode.window.showQuickPick(items,{placeHolder:"Choose an analysis to review",matchOnDetail:true});
        if (!picked) { return; }
        const proposal = picked.need.proposal!;
        const tests = await toolbox.test(proposal);
        const document = await vscode.workspace.openTextDocument({language:"javascript",content:describe(picked.need,tests)});
        await vscode.window.showTextDocument(document);
        const passed = tests.every(test => test.passed);
        // Not modal: the developer must be able to read the code first.
        const action = await vscode.window.showInformationMessage(
            "DevRecall: Let future investigations use \"" + proposal.name + "\"?" + (passed ? "" : " It cannot be approved while a test fails."),
            ...(passed ? ["Approve"] : []), "Reject");
        if (action === "Approve") {
            const final = await toolbox.approve(picked.need.id,codeHash(proposal));
            const failed = final.find(test => !test.passed);
            vscode.window.showInformationMessage(failed
                ? "DevRecall: Not approved. Test failed: " + failed.name : "DevRecall: " + proposal.name + " is now available to future investigations.");
        } else if (action === "Reject") {
            await toolbox.reject(picked.need.id);
        }
    } catch (error) {
        vscode.window.showErrorMessage("DevRecall: Proposed analyses could not be reviewed: " + (error instanceof Error ? error.message : String(error)));
    }
}
