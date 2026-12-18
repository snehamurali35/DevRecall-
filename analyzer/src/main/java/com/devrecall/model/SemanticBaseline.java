package com.devrecall.model;

import java.util.List;

/** Redacted, bounded lexical evidence recorded when intent is confirmed. */
public record SemanticBaseline(String methodFingerprint, List<String> facts) {}
