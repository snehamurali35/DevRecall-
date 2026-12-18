import * as vscode from "vscode";

import type { AnalyzerOutput } from "core"
    with { "resolution-mode": "import" };

export class VerificationPresenter {

    present(result: AnalyzerOutput): void {

        const violations = result.verificationResults.filter(
            verification => verification.status === "VIOLATED"
        );

        for (const violation of violations.slice(0, 3)) {

            const decision = result.memory.decisions.find(item =>
                item.id === violation.decisionId
            );
            const condition = decision?.condition;
            const assumption = decision?.assumption ??
                (condition ? `${condition.check} ${condition.operator} ${condition.expected}` : "Recorded condition");
            vscode.window.showWarningMessage(
                `DevRecall: Historical assumption violated. ` +
                `Requirement: ${decision?.requirement ?? violation.reason}. ` +
                `Assumption: ${assumption}. ` +
                `Expected: ${violation.expected}; current: ${violation.actual}.`
            );
        }
    }
}