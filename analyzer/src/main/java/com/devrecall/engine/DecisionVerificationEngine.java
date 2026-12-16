package com.devrecall.engine;

import com.devrecall.checker.ConditionChecker;
import com.devrecall.model.*;

import com.devrecall.checker.SourceMatcher;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import com.devrecall.checker.SourceMatcher;
import java.nio.file.Path;

public class DecisionVerificationEngine {


    private final Map<String, ConditionChecker> checkers =
        new HashMap<>();
    private final SourceMatcher sourceMatcher = new SourceMatcher();


    public DecisionVerificationEngine(
            List<ConditionChecker> conditionCheckers) {

        for (ConditionChecker checker : conditionCheckers) {
            checkers.put(checker.checkType(), checker);
        }
    }

    public List<VerificationResult> verify(
        DecisionMemory memory,
        AnalysisResult analysis,
        Path projectRoot) {

        List<VerificationResult> results =
            new ArrayList<>();

        for (Decision decision : memory.decisions()) {

            if (!"accepted".equals(decision.status())) {
                continue;
            }

            Condition condition = decision.condition();

            if (condition == null) {
                continue;
            }
            boolean sourceExists = sourceMatcher.matches(
                decision.source(),
                analysis.detections(),
                projectRoot
            );
            
            if (!sourceExists) {
            
                results.add(new VerificationResult(
                    decision.id(),
                    decision.title(),
                    VerificationStatus.UNKNOWN,
                    decision.reason(),
                    condition.expected(),
                    null,
                    decision.consequence()
                ));
            
                continue;
            }
            ConditionChecker checker =
                checkers.get(condition.check());

            if (checker == null) {

                results.add(new VerificationResult(
                    decision.id(),
                    decision.title(),
                    VerificationStatus.UNKNOWN,
                    decision.reason(),
                    condition.expected(),
                    null,
                    decision.consequence()
                ));

                continue;
            }

            results.add(checker.check(decision, analysis));
        }

        return results;
    }
}