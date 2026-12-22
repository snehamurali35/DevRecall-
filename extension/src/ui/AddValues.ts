import * as vscode from "vscode";

/** Decisions saved before values were recorded cannot show that a limit moved; this gives them today's values. */
export async function addValuesToDecisions(root: string, analyzerPath: string): Promise<void> {
    const { AnalyzerClient, DecisionStore, DependencyIndex, addRecordedValues } = await import("core");
    const store = new DecisionStore(root);
    const scan = await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:"DevRecall: Reading the project"},
        () => new AnalyzerClient(analyzerPath).indexProject(root));
    const index = new DependencyIndex(root,scan.sources);
    const preview = addRecordedValues((await store.load()).decisions,index);
    const skipped = preview.changed.length
        ? ` ${preview.changed.length} cannot be updated, because their code changed after they were saved: ${preview.changed.join(", ")}.` : "";
    if (!preview.filled.length) {
        vscode.window.showInformationMessage("DevRecall: No saved decision needs values added." + skipped);
        return;
    }
    const answer = await vscode.window.showInformationMessage(
        `DevRecall: Add number and text values to ${preview.filled.length} saved decision(s)?`,
        {modal:true,detail:"Their code has not changed since they were saved, so its values are the ones you confirmed. " +
            "Constants declared outside the method, such as MAX_LIMIT, are taken as they are now: check that they still have the value you meant. " +
            "Values that look like passwords or keys are left out. The values are written to decisions.json." + skipped},"Add Values");
    if (answer !== "Add Values") return;
    await store.update(decisions => addRecordedValues(decisions,index).decisions);
    vscode.window.showInformationMessage(`DevRecall: Added values to ${preview.filled.length} saved decision(s).`);
}
