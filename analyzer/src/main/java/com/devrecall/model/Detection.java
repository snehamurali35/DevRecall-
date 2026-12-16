package com.devrecall.model;

import java.util.Map;

public record Detection(
    String patternId,
    String category,
    String filePath,
    String className,
    String fieldName,
    String symbol,
    int lineNumber,
    Map<String, Object> evidence
) {}