package com.devrecall.model;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/** Redacted, bounded lexical evidence recorded when intent is confirmed. */
public record SemanticBaseline(String methodFingerprint, List<String> facts,
                               @JsonInclude(JsonInclude.Include.NON_NULL) List<String> semanticShape) {}
