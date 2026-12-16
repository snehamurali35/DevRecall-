package com.devrecall.detector;

import com.devrecall.model.Detection;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.body.*;
import com.github.javaparser.ast.expr.MethodCallExpr;

import java.nio.file.Path;
import java.util.*;

public class InMemoryStateDetector implements PatternDetector {

    private static final Set<String> SPRING_ANNOTATIONS =
        Set.of("Service", "Component", "Repository",
               "Controller", "RestController");

    private static final Set<String> COLLECTION_TYPES =
        Set.of("Map", "HashMap", "ConcurrentHashMap",
               "List", "ArrayList", "Set", "HashSet");

    private static final Set<String> MUTATION_OPERATIONS =
        Set.of("put", "putAll", "merge", "remove",
               "clear", "add", "addAll", "set",
               "compute", "computeIfAbsent",
               "computeIfPresent", "replace");

    @Override
    public List<Detection> detect(
            CompilationUnit cu,
            Path filePath) {

        List<Detection> detections = new ArrayList<>();

        for (ClassOrInterfaceDeclaration clazz :
                cu.findAll(ClassOrInterfaceDeclaration.class)) {

            boolean springManaged = clazz.getAnnotations()
                .stream()
                .anyMatch(annotation ->
                    SPRING_ANNOTATIONS.contains(
                        annotation.getName().getIdentifier()
                    )
                );

            if (!springManaged) {
                continue;
            }

            for (FieldDeclaration field : clazz.getFields()) {

                for (VariableDeclarator variable :
                        field.getVariables()) {

                    String type = variable.getTypeAsString();
                    String baseType = type.split("<")[0];
                    String fieldName = variable.getNameAsString();

                    if (!COLLECTION_TYPES.contains(baseType)) {
                        continue;
                    }

                    List<String> mutations = new ArrayList<>();
                    List<String> relevantMethods = new ArrayList<>();

                    for (MethodDeclaration method :
                            clazz.getMethods()) {

                        for (MethodCallExpr call :
                                method.findAll(MethodCallExpr.class)) {

                            String scope = call.getScope()
                                .map(Object::toString)
                                .orElse("");

                            boolean targetsField =
                                scope.equals(fieldName) ||
                                scope.equals("this." + fieldName);

                            boolean isMutation =
                                MUTATION_OPERATIONS.contains(
                                    call.getNameAsString()
                                );

                            if (targetsField && isMutation) {

                                mutations.add(call.toString());

                                if (!relevantMethods.contains(
                                        method.toString())) {

                                    relevantMethods.add(
                                        method.toString()
                                    );
                                }
                            }
                        }
                    }

                    if (mutations.isEmpty()) {
                        continue;
                    }

                    Map<String, Object> evidence =
                        new LinkedHashMap<>();

                    evidence.put("springManaged", true);
                    evidence.put("declaredType", type);
                    evidence.put("classLevelField", true);
                    evidence.put("finalField", field.isFinal());

                    evidence.put("initializer",
                        variable.getInitializer()
                            .map(Object::toString)
                            .orElse("")
                    );

                    evidence.put("mutations", mutations);
                    evidence.put("relevantMethods", relevantMethods);
                    String qualifiedClassName = clazz.getFullyQualifiedName()
                    .orElse(clazz.getNameAsString());
                
                String symbol = qualifiedClassName + "#" + fieldName;
                detections.add(new Detection(
                    "MUTABLE_IN_MEMORY_STATE",
                    "state-management",
                    filePath.toString(),
                    clazz.getNameAsString(),
                    fieldName,
                    symbol,
                    variable.getBegin()
                        .map(position -> position.line)
                        .orElse(-1),
                    evidence
                ));
                }
            }
        }

        return detections;
    }
}