package com.devrecall.model;

public record Decision(
    String id,
    String category,
    String title,
    String reason,
    DecisionSource source,
    Condition condition,
    String consequence,
    String status,
    String considerationId,
    // Optional additive fields: older schemaVersion 1 records remain readable.
    String requirement,
    String assumption,
    String discoveryOrigin,
    java.util.List<String> evidence,
    SemanticBaseline semanticBaseline,
    java.util.List<DecisionDependency> dependencies,
    java.util.List<String> dataKeys
) {}