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
    java.util.List<String> dataKeys,
    com.fasterxml.jackson.databind.JsonNode discoveryContext,
    // How the decision came about and what it governs. Only the core reads it.
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    com.fasterxml.jackson.databind.JsonNode contract,
    // What later code is searched for. Only the core reads it.
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    com.fasterxml.jackson.databind.JsonNode check
) {}