package com.devrecall.model;

public record DecisionSource(
    String file,
    String symbol,
    String fingerprint,
    String patternId
) {}