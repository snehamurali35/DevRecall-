import * as vscode from "vscode";

import type { AnalyzerOutput } from "core"
    with { "resolution-mode": "import" };

export class VerificationPresenter {

    present(result: AnalyzerOutput): void {

        const violations = result.verificationResults.filter(
            verification => verification.status === "VIOLATED"
        );

        for (const violation of violations.slice(0, 3)) {

            vscode.window.showWarningMessage(
                `DevRecall: Historical assumption violated. ` +
                `Previous intent: ${violation.reason}. ` +
                `Expected value: ${violation.expected}. ` +
                `Current value: ${violation.actual}.`
            );
        }
    }
}