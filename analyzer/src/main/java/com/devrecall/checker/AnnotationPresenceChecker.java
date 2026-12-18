package com.devrecall.checker;

import com.devrecall.model.*;

/** Checks explicit source annotation presence, not actual transaction behavior. */
public final class AnnotationPresenceChecker implements ConditionChecker {
    private static final String TRANSACTIONAL = "org.springframework.transaction.annotation.Transactional";

    @Override
    public String checkType() { return "annotation-presence"; }

    @Override
    public boolean requiresDetection() { return false; }

    @Override
    public VerificationResult check(Decision decision, AnalysisResult analysis) {
        Condition condition = decision.condition();
        Boolean actual = null;
        if (condition.expected() instanceof Boolean &&
            "eq".equals(condition.operator()) &&
            condition.target() != null && TRANSACTIONAL.equals(condition.target().annotation()) &&
            analysis.sourceFacts() != null && decision.source() != null) {
            var matches = analysis.sourceFacts().methods().stream()
                .filter(method -> method.symbol().equals(decision.source().symbol()))
                .toList();
            if (matches.size() == 1) {
                MethodFacts method = matches.getFirst();
                if (method.annotations().contains(TRANSACTIONAL)) {
                    actual = true;
                } else if (!method.unresolvedAnnotations().contains("Transactional")) {
                    actual = false;
                }
            }
        }
        VerificationStatus status = actual == null ? VerificationStatus.UNKNOWN :
            actual.equals(condition.expected()) ? VerificationStatus.SATISFIED : VerificationStatus.VIOLATED;
        return new VerificationResult(decision.id(), decision.title(), status,
            decision.reason(), condition.expected(), actual, decision.consequence());
    }
}
