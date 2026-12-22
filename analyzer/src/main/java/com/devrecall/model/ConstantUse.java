package com.devrecall.model;

/**
 * A constant a method reads. The key is the candidate qualified name; the value is present only when it is
 * declared in the same file with a number or a text.
 */
public record ConstantUse(String name, String key, String value) {}
