package com.devrecall.engine;

import com.devrecall.checker.ConditionChecker;
import com.devrecall.checker.SourceMatcher;
import com.devrecall.model.*;
import java.nio.file.Path;
import java.util.*;

public class DecisionVerificationEngine {
    private final Map<String, ConditionChecker> checkers = new HashMap<>();
    private final SourceMatcher sourceMatcher = new SourceMatcher();

    public DecisionVerificationEngine(List<ConditionChecker> conditionCheckers) {
        for (ConditionChecker checker : conditionCheckers) {
            checkers.put(checker.checkType(), checker);
        }
    }

    public List<VerificationResult> verify(DecisionMemory memory, AnalysisResult analysis, Path projectRoot) {
        List<VerificationResult> results = new ArrayList<>();
        for (Decision decision : memory.decisions()) {
            if (!"accepted".equals(decision.status()) || decision.condition() == null) continue;
            Condition condition = decision.condition();
            ConditionChecker checker = checkers.get(condition.check());

            boolean sourceMatches = checker != null && (checker.requiresDetection()
                ? sourceMatcher.matches(decision.source(), analysis.detections(), projectRoot)
                : matchesAnalyzedFile(decision.source(), analysis, projectRoot));

            if (!sourceMatches) {
                results.add(new VerificationResult(decision.id(), decision.title(), VerificationStatus.UNKNOWN,
                    decision.reason(), condition.expected(), null, decision.consequence()));
                continue;
            }
            results.add(checker.check(decision, analysis));
        }
        return results;
    }

    private boolean matchesAnalyzedFile(DecisionSource source, AnalysisResult analysis, Path root) {
        if (source == null || source.file() == null || source.symbol() == null || analysis.sourceFacts() == null) {
            return false;
        }
        return root.resolve(source.file()).toAbsolutePath().normalize()
            .equals(Path.of(analysis.sourceFacts().filePath()).toAbsolutePath().normalize());
    }
}
