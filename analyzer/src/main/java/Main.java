package com.devrecall;

import com.devrecall.engine.AnalysisEngine;
import com.devrecall.engine.DecisionVerificationEngine;
import com.devrecall.detector.InMemoryStateDetector;
import com.devrecall.detector.MultiplePersistenceCallsDetector;
import com.devrecall.checker.AnnotationPresenceChecker;
import com.devrecall.checker.DeploymentReplicaChecker;
import com.devrecall.memory.DecisionStore;
import com.devrecall.model.*;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;

public class Main {

    public static void main(String[] args) throws Exception {

        if (args.length < 2) {
            System.err.println(
                "Provide a Java file path and project root."
            );
            return;
        }

        Path filePath = Path.of(args[0]);
        Path projectRoot = Path.of(args[1]);

        // 1. Analyze current code and configuration
        AnalysisEngine engine = new AnalysisEngine(
            List.of(new InMemoryStateDetector(), new MultiplePersistenceCallsDetector())
        );

        AnalysisResult analysis =
            engine.analyze(filePath, projectRoot);

        // 2. Load saved engineering decisions
        DecisionStore store = new DecisionStore();

        DecisionMemory memory = store.load(projectRoot);

        // 3. Register supported condition checkers
        DecisionVerificationEngine verificationEngine =
            new DecisionVerificationEngine(
                List.of(new DeploymentReplicaChecker(), new AnnotationPresenceChecker())
            );

        // 4. Verify previously accepted decisions
        List<VerificationResult> verificationResults =
            verificationEngine.verify(memory, analysis, projectRoot);

        // 5. Return combined JSON output
        ObjectMapper mapper = new ObjectMapper();

        System.out.println(
            mapper.writerWithDefaultPrettyPrinter()
                .writeValueAsString(Map.of(
                    "analysis", analysis,
                    "memory", memory,
                    "verificationResults", verificationResults
                ))
        );
    }
}