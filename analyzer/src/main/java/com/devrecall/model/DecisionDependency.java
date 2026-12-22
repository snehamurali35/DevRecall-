package com.devrecall.model;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/** Lexical snapshot of a candidate dependency at confirmation time. */
public record DecisionDependency(String file, String symbol, String relationship,
                                 String methodFingerprint, List<String> facts,
                                 @JsonInclude(JsonInclude.Include.NON_NULL) DependencyLink via,
                                 @JsonInclude(JsonInclude.Include.NON_NULL) List<String> semanticShape) {
    /** Optional intermediate method used to reach an investigated dependency. */
    public record DependencyLink(String file, String symbol) {}

    /** Keep the existing constructor available for direct or legacy dependencies. */
    public DecisionDependency(String file, String symbol, String relationship,
                              String methodFingerprint, List<String> facts) {
        this(file, symbol, relationship, methodFingerprint, facts, null, null);
    }
}
