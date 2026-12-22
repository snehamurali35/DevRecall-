package com.devrecall.model;

/** A final field declared with a number or a text. Values that look like secrets are never recorded. */
public record ValueConstant(String key, String value, int lineNumber) {}
