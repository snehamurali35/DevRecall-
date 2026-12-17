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
    String considerationId
) {}