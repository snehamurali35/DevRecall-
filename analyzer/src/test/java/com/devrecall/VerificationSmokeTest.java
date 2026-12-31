package com.devrecall;

import com.devrecall.checker.*;
import com.devrecall.engine.DecisionVerificationEngine;
import com.devrecall.model.*;

import java.nio.file.Path;
import java.util.*;

public class VerificationSmokeTest {
    private static final String ANN = "org.springframework.transaction.annotation.Transactional";
    private static final String SYMBOL = "demo.OrderService#createOrder(String)";
    private static final Path ROOT = Path.of("demo").toAbsolutePath().normalize();
    private static final Path FILE = ROOT.resolve("OrderService.java");
    private static final DecisionVerificationEngine ENGINE = new DecisionVerificationEngine(
        List.of(new DeploymentReplicaChecker(), new AnnotationPresenceChecker()));

    private static Decision decision(String pattern, String symbol, Condition condition) {
        return new Decision("test", "data-integrity", "Requirement", "Intent",
            new DecisionSource("OrderService.java", symbol, "", pattern),
            condition, "Possible risk", "accepted", "concern",
            null, null, null, null, null, null, null, null, null, null);
    }

    private static void expect(Decision decision, AnalysisResult analysis, VerificationStatus expected) {
        VerificationResult result = ENGINE.verify(new DecisionMemory(1, List.of(decision)), analysis, ROOT).getFirst();
        if (result.status() != expected) {
            throw new AssertionError("Expected " + expected + " but received " + result);
        }
    }

    private static AnalysisResult annotation(List<String> annotations, List<String> unresolved, String symbol, Path file) {
        return new AnalysisResult(List.of(), null, new SourceFacts(file.toString(), List.of(
            new MethodFacts(symbol, "demo.OrderService", "createOrder", 5, annotations, unresolved, List.of())
        )));
    }

    public static void main(String[] args) {
        Condition sourceCondition = new Condition("annotation-presence", "eq", true, new Condition.Target(ANN));
        Decision source = decision("MULTIPLE_PERSISTENCE_CALLS", SYMBOL, sourceCondition);
        expect(source, annotation(List.of(ANN), List.of(), SYMBOL, FILE), VerificationStatus.SATISFIED);
        // No original detection exists; the structural check still works.
        expect(source, annotation(List.of(), List.of(), SYMBOL, FILE), VerificationStatus.VIOLATED);
        expect(source, annotation(List.of(), List.of("Transactional"), SYMBOL, FILE), VerificationStatus.UNKNOWN);
        expect(source, annotation(List.of(), List.of(), "demo.Other#method()", FILE), VerificationStatus.UNKNOWN);
        expect(source, annotation(List.of(), List.of(), SYMBOL, ROOT.resolve("Other.java")), VerificationStatus.UNKNOWN);
        expect(decision("MULTIPLE_PERSISTENCE_CALLS", SYMBOL,
            new Condition("annotation-presence", "eq", 1, new Condition.Target(ANN))),
            annotation(List.of(ANN), List.of(), SYMBOL, FILE), VerificationStatus.UNKNOWN);

        String stateSymbol = "demo.OrderService#buckets";
        Decision replica = decision("MUTABLE_IN_MEMORY_STATE", stateSymbol,
            new Condition("deployment-replicas", "lte", 1, null));
        Detection detection = new Detection("MUTABLE_IN_MEMORY_STATE", "state-management", FILE.toString(),
            "OrderService", "buckets", stateSymbol, 2, Map.of());
        expect(replica, new AnalysisResult(List.of(detection), new DeploymentContext("demo", 1, "deployment.yaml"), null), VerificationStatus.SATISFIED);
        expect(replica, new AnalysisResult(List.of(detection), new DeploymentContext("demo", 3, "deployment.yaml"), null), VerificationStatus.VIOLATED);
        expect(replica, new AnalysisResult(List.of(detection), null, null), VerificationStatus.UNKNOWN);
        System.out.println("Verification smoke tests passed (9 cases).");
    }
}
