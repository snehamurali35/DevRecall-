package com.devrecall.checker;

import com.devrecall.model.*;

public class DeploymentReplicaChecker
        implements ConditionChecker {

    @Override
    public String checkType() {
        return "deployment-replicas";
    }

    @Override
    public VerificationResult check(
            Decision decision,
            AnalysisResult analysis) {

        DeploymentContext context =
            analysis.deploymentContext();

        Condition condition = decision.condition();

        Integer expected = condition.expected() instanceof Integer number && number >= 0
            ? number : null;

        Integer actual = context == null
            ? null
            : context.configuredReplicas();

        VerificationStatus status;

        if (actual == null || expected == null
                || condition.operator() == null || condition.target() != null) {

            status = VerificationStatus.UNKNOWN;

        } else {

            status = switch (condition.operator()) {

                case "lte" -> actual <= expected
                    ? VerificationStatus.SATISFIED
                    : VerificationStatus.VIOLATED;

                case "gte" -> actual >= expected
                    ? VerificationStatus.SATISFIED
                    : VerificationStatus.VIOLATED;

                case "eq" -> actual.equals(expected)
                    ? VerificationStatus.SATISFIED
                    : VerificationStatus.VIOLATED;

                default -> VerificationStatus.UNKNOWN;
            };
        }

        return new VerificationResult(
            decision.id(),
            decision.title(),
            status,
            decision.reason(),
            condition.expected(),
            actual,
            decision.consequence()
        );
    }
}