package com.devrecall.model;

public record VerificationResult(
    String decisionId,
    String title,
    VerificationStatus status,
    String reason,
    Integer expected,
    Integer actual,
    String consequence
) {}