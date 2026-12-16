package com.devrecall.checker;

import com.devrecall.model.AnalysisResult;
import com.devrecall.model.Decision;
import com.devrecall.model.VerificationResult;

public interface ConditionChecker {

    String checkType();

    VerificationResult check(
        Decision decision,
        AnalysisResult analysis
    );
}