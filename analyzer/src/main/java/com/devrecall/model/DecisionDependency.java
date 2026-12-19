package com.devrecall.model;
import java.util.List;

/** Lexical snapshot of a candidate dependency at confirmation time. */
public record DecisionDependency(String file, String symbol, String relationship,
                                 String methodFingerprint, List<String> facts) {}
