package com.devrecall.model;

import java.util.List;

/** Candidate call edges derived from declared receiver types, not runtime dispatch. */
public record MethodLinks(String symbol, String ownerType, String methodName, int arity,
                          boolean varargs, List<CallReference> calls) {
    public record CallReference(String targetType, String methodName, int arity) {}
}
