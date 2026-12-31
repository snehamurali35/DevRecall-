import * as vscode from "vscode";
import type {
    GeneratedQuestion, RawAnswer, ConfirmedAnswer, Condition,
    SupportedCheck, AnalysisResult, DecisionValidator, ConditionEvaluation
} from "core" with { "resolution-mode": "import" };

const operatorLabels: Record<string, string> = {
    lte: "at most",
    gte: "at least",
    eq: "exactly"
};

function describe(condition: Condition): string {
    if (condition.check === "annotation-presence") {
        return `Explicit ${condition.target?.annotation} on method or class: ${condition.expected ? "present" : "absent"}`;
    }
    return `${condition.check}: ${operatorLabels[condition.operator] ?? condition.operator} ${condition.expected}`;
}

function evaluationDetail(evaluation: ConditionEvaluation): string {
    if (evaluation.status === "UNKNOWN") {
        return "Current value unknown; the intended condition can still be remembered.";
    }
    return `Current value: ${evaluation.actual}. Condition ${evaluation.status.toLowerCase()}.`;
}

type IntentItem = vscode.QuickPickItem & (
    { intentKind: "answer"; option: RawAnswer } |
    { intentKind: "custom" } |
    { intentKind: "unsure" } |
    { intentKind: "impossible" } |
    { intentKind: "dismiss" }
);

type EarlierDecision = { id: string; text: string };

export class QuestionPresenter {
    /** All decisions found in a change, before the first of them is asked about. Undefined when the list is closed. */
    async overview(questions: GeneratedQuestion[], open: string[]): Promise<GeneratedQuestion[] | undefined> {
        const topic = (question: GeneratedQuestion) => (question.detection.evidence?.change as { topic?: string } | undefined)?.topic ?? question.question.question;
        if (questions.length + open.length < 2) {return questions;}
        const picked = await vscode.window.showQuickPick([
            ...questions.map((question, i) => ({ label: `${i + 1}. ${topic(question)}`, detail: "Ready to be answered", first: question as GeneratedQuestion | undefined })),
            ...open.map((text, i) => ({ label: `${questions.length + i + 1}. ${text}`, detail: "Still open. It is asked about after these.", first: undefined }))
        ], { title: `This code holds ${questions.length + open.length} decisions`, placeHolder: "Choose where to start", ignoreFocusOut: true });
        if (!picked) {return undefined;}
        return picked.first ? [picked.first, ...questions.filter(question => question !== picked.first)] : questions;
    }

    /** Asks the question and, when it is about an earlier decision, whether the answer takes its place. */
    async present(
        result: GeneratedQuestion,
        analysis: AnalysisResult,
        checks: SupportedCheck[],
        validator: DecisionValidator
    ): Promise<ConfirmedAnswer | undefined> {
        const answer = await this.ask(result, analysis, checks, validator);
        const earlier = result.detection.evidence?.earlier as EarlierDecision | undefined;
        if (!answer?.intentConfirmed || !earlier || answer.keepsEarlier) {
            return answer;
        }
        const choice = await vscode.window.showQuickPick([
            { label: "Replace the earlier decision", detail: "It stays in decisions.json as history and is no longer checked.", replace: true },
            { label: "Keep both", detail: "Later changes are checked against both.", replace: false }
        ], { title: "You decided earlier: " + earlier.text, placeHolder: "New: " + (answer.requirement ?? answer.reason), ignoreFocusOut: true });
        if (!choice) {
            return undefined;
        }
        return choice.replace ? { ...answer, replaces: earlier.id } : answer;
    }

    private async ask(
        result: GeneratedQuestion,
        analysis: AnalysisResult,
        checks: SupportedCheck[],
        validator: DecisionValidator
    ): Promise<ConfirmedAnswer | undefined> {
        const { question } = result;
        if (question.options.some(option => option.check)) {return this.askChecked(result);}
        const citations = result.detection.evidence?.citations;
        const evidence = Array.isArray(citations) ? citations.join("; ") : "";
        const items: IntentItem[] = question.options
            .filter(option => option.label.trim().toLowerCase() !== "not sure")
            .map<IntentItem>(option => ({
                intentKind: "answer",
                label: option.label,
                // A question about a concrete case shows what will be remembered, and what the code does now as computed.
                detail: option.keepsEarlier ? `Keeps: ${option.requirement} | ${option.currentCodeImpact}` : option.requirement ? `${option.outcome ? option.outcome + " | " : ""}${option.currentCodeImpact.startsWith("The current code does something else") ? "Not in the code yet. " : ""}${result.detection.evidence?.change ? (option.reason ?? /Reason: (.*)$/s.exec(option.requirement)?.[1] ?? "") : `Saves: ${option.requirement}${result.detection.evidence?.earlier ? " | Next you can replace the earlier decision." : ""} | ${option.currentCodeImpact}`}`
                    : `AI assessment (not verified): ${option.currentCodeImpact}` + (evidence ? ` | Evidence: ${evidence}` : ""),
                option
            }));

        // Only the developer knows what never comes up. It is remembered, so that DevRecall does not ask about it again.
        const moment = typeof result.detection.evidence?.moment === "string" ? result.detection.evidence.moment.replace(/[.\s]+$/, "") : "";
        if (moment) {
            items.push({ intentKind: "impossible", label: "This can't happen", detail: `Remembers that this never comes up: ${moment}. No rule is saved.` });
        }
        items.push(
            { intentKind: "custom", label: "Specify another intent...", detail: "Remember a requirement in your own words." },
            { intentKind: "unsure", label: "Not sure", detail: "Leave this concern unresolved." }
        );

        if (result.discoveryOrigin === "ai-discovered") {
            items.push({
                intentKind: "dismiss", label: "Not relevant — dismiss discovery",
                detail: "Remember this feedback for this method snapshot. No monitoring condition will be saved."
            });
        }
        const selected = await vscode.window.showQuickPick(items, {
            title: result.discoveryOrigin === "ai-discovered"
                ? "AI discovery (unverified): " + question.question : question.question,
            placeHolder: evidence && !result.detection.evidence?.change ? question.explanation + " | Evidence: " + evidence : question.explanation,
            ignoreFocusOut: true
        });
        if (!selected) {
            return undefined;
        }

        if (selected.intentKind === "impossible") {
            return {
                label: "This can't happen",
                reason: `This can't happen: ${moment}.`,
                consequence: question.explanation,
                currentCodeImpact: "The developer says that this never comes up.",
                intentConfirmed: false, dismissed: true, condition: null
            };
        }
        if (selected.intentKind === "dismiss") {
            return {
                label: "Not relevant",
                reason: "Developer dismissed this discovery for the current evidence.",
                consequence: question.explanation,
                currentCodeImpact: "Unverified discovery dismissed by developer.",
                intentConfirmed: false, dismissed: true, condition: null
            };
        }
        if (selected.intentKind === "unsure") {
            return {
                label: "Not sure",
                reason: "Developer has not confirmed the intended behavior.",
                consequence: question.explanation,
                currentCodeImpact: "Intended behavior is unresolved.",
                intentConfirmed: false,
                condition: null
            };
        }

        if (selected.intentKind === "custom") {
            const intent = await vscode.window.showInputBox({
                title: "What behavior must this code preserve?",
                prompt: "Enter the engineering or business requirement.",
                ignoreFocusOut: true,
                validateInput: value => value.trim() ? undefined : "Enter the intended behavior."
            });
            if (intent === undefined) {
                return undefined;
            }
            return {
                label: intent.trim(), reason: intent.trim(),
                consequence: question.explanation,
                currentCodeImpact: "The current code has not been evaluated against this custom requirement.",
                intentConfirmed: true, condition: null
            };
        }

        // Selecting a substantive intent confirms the requirement, not the implementation.
        // Only ask a follow-up when a machine-checkable condition was proposed.
        const option = selected.option;
        let condition: Condition | null = null;
        if (option.proposedCondition) {
            const confirmed = await this.confirmMonitoring(
                option.proposedCondition, analysis, checks, validator, result.detection.symbol
            );
            if (confirmed === undefined) {
                return undefined;
            }
            condition = confirmed;
        }

        return {
            label: option.label,
            reason: option.requirement ?? option.label,
            ...(option.keepsEarlier ? { keepsEarlier: (result.detection.evidence?.earlier as EarlierDecision | undefined)?.id } : {}),
            ...(option.requirement ? { requirement: option.requirement } : {}),
            ...(option.expected ? { expected: option.expected } : {}),
            ...(option.version ? { version: option.version } : {}),
            consequence: option.consequence,
            currentCodeImpact: option.currentCodeImpact,
            intentConfirmed: true,
            condition
        };
    }

    /** Every answer here can be looked up in later code, so there is no place for one in own words. */
    private async askChecked({ question }: GeneratedQuestion): Promise<ConfirmedAnswer | undefined> {
        const none = { label: "None of these", detail: "Saves nothing.", option: undefined as RawAnswer | undefined };
        const picked = await vscode.window.showQuickPick([
            ...question.options.map(option => ({ label: option.label, detail: `${option.currentCodeImpact} Later code is checked for this: ${option.check?.looksFor}`, option: option as RawAnswer | undefined })), none
        ], { title: question.question, placeHolder: question.explanation, ignoreFocusOut: true });
        const option = picked?.option;
        if (!option) {return picked ? { label: none.label, reason: none.label, consequence: "", currentCodeImpact: "", intentConfirmed: false, condition: null, nothing: true } : undefined;}
        return { label: option.label, reason: option.requirement ?? option.label, ...(option.requirement ? { requirement: option.requirement } : {}), consequence: option.consequence,
            currentCodeImpact: option.currentCodeImpact, intentConfirmed: true, condition: null, ...(option.check ? { check: option.check } : {}) };
    }

    private async confirmMonitoring(
        proposed: Condition,
        analysis: AnalysisResult,
        checks: SupportedCheck[],
        validator: DecisionValidator,
        symbol: string
    ): Promise<Condition | null | undefined> {
        const evaluation = validator.evaluateCondition(proposed, analysis, checks, symbol);
        const choices: (vscode.QuickPickItem & { action: "use" | "edit" | "none" })[] = [
            {
                label: `Monitor ${describe(proposed)}`,
                detail: evaluationDetail(evaluation),
                action: "use"
            },
            {
                label: "Remember intent without this automatic check",
                detail: "Choose this if the condition does not express your actual requirement.",
                action: "none"
            }
        ];
        if (typeof proposed.expected === "number") {
            choices.splice(1, 0, { label: "Edit the comparison or threshold", action: "edit" });
        }
        const selection = await vscode.window.showQuickPick(choices, {
            title: "Does this proposed check represent your intent?",
            placeHolder: "Confirm the requirement even if the current value violates it.",
            ignoreFocusOut: true
        });
        if (!selection) {
            return undefined;
        }
        if (selection.action === "use") {
            return proposed;
        }
        if (selection.action === "none") {
            return null;
        }

        const check = checks.find(item => item.checkId === proposed.check);
        if (!check) {
            return undefined;
        }
        const operator = await vscode.window.showQuickPick(
            check.operators.map(value => ({ label: operatorLabels[value] ?? value, value })),
            { title: "Select the intended comparison", ignoreFocusOut: true }
        );
        if (!operator) {
            return undefined;
        }
        const actual = validator.currentValue(check.checkId, analysis);
        const value = await vscode.window.showInputBox({
            title: `Expected value (current: ${actual ?? "unknown"})`,
            value: String(proposed.expected),
            prompt: "Set the requirement, not necessarily the current value.",
            ignoreFocusOut: true,
            validateInput: text => {
                if (!/^-?\d+$/.test(text.trim()) || !Number.isSafeInteger(Number(text))) {
                    return "Enter an integer.";
                }
                try {
                    validator.evaluateCondition({
                        check: check.checkId,
                        operator: operator.value,
                        expected: Number(text)
                    }, analysis, checks);
                    // Valid conditions are allowed even if currently violated or unknown.
                    return undefined;
                } catch (error) {
                    return error instanceof Error ? error.message : String(error);
                }
            }
        });
        if (value === undefined) {
            return undefined;
        }
        return { check: check.checkId, operator: operator.value, expected: Number(value) };
    }
}
