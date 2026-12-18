package com.devrecall.checker;

import com.devrecall.model.AnalysisResult;
import com.devrecall.model.Decision;
import com.devrecall.model.VerificationResult;

public interface ConditionChecker {

    String checkType();

    // Structural checks use stable source facts rather than requiring the
    // original detection to reappear after a refactor.
    default boolean requiresDetection() { return true; }

    VerificationResult check(
        Decision decision,
        AnalysisResult analysis
    );
}