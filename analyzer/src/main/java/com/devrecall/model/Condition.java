package com.devrecall.model;

public record Condition(
    String check,
    String operator,
    Integer expected
) {}