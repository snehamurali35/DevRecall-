package com.devrecall.model;

import java.util.List;

/** Lexical source facts, not proof of runtime behavior or resolved call targets. */
public record MethodFacts(
    String symbol,
    String className,
    String methodName,
    int lineNumber,
    List<String> annotations,
    List<String> unresolvedAnnotations,
    List<String> calls,
    boolean hasBody,
    List<String> statementKinds,
    List<String> modifiers,
    String returnType,
    String bodyFingerprint,
    List<String> semanticShape,
    boolean semanticShapeComplete,
    List<DataAccess> dataAccesses,
    List<String> behaviorFacts,
    boolean dataAccessComplete,
    boolean businessFactsComplete,
    List<String> parameterNames,
    /** The same behavior facts, in the same order, with number and text values. Values that look like secrets stay hidden. */
    List<String> behaviorWithValues,
    List<ConstantUse> constants,
    List<String> annotationValues
) {
    public MethodFacts(String symbol, String className, String methodName, int lineNumber,
                       List<String> annotations, List<String> unresolvedAnnotations, List<String> calls) {
        this(symbol, className, methodName, lineNumber, annotations, unresolvedAnnotations, calls,
            true, List.of(), List.of(), "", "", List.of(), false, List.of(), List.of(), false, false, List.of(), List.of(), List.of(), List.of());
    }
}
