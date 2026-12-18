package com.devrecall.model;

/** JSON scalar expected values are validated by the selected checker. */
public record Condition(String check, String operator, Object expected, Target target) {
    public record Target(String annotation) {}
}
