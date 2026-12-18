package com.devrecall.model;

public record VerificationResult(
    String decisionId,
    String title,
    VerificationStatus status,
    String reason,
    Object expected,
    Object actual,
    String consequence
) {}