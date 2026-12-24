package com.devrecall.facts;

import com.devrecall.model.MethodFacts;
import com.devrecall.model.SourceFacts;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.Node;
import com.github.javaparser.ast.comments.Comment;
import com.github.javaparser.ast.expr.SimpleName;
import com.github.javaparser.ast.expr.BinaryExpr;
import com.github.javaparser.ast.expr.UnaryExpr;
import com.github.javaparser.ast.expr.AssignExpr;
import com.github.javaparser.ast.expr.BooleanLiteralExpr;
import com.github.javaparser.ast.body.ClassOrInterfaceDeclaration;
import com.github.javaparser.ast.body.MethodDeclaration;
import com.github.javaparser.ast.expr.AnnotationExpr;
import com.github.javaparser.ast.expr.MethodCallExpr;

import com.github.javaparser.ast.stmt.Statement;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;

/** Reusable facts for known detectors and later evidence-grounded AI discovery. */
public final class SourceFactsExtractor {
    public SourceFacts extract(CompilationUnit cu, Path path) {
        Map<String, String> imports = new HashMap<>();
        cu.getImports().stream()
            .filter(i -> !i.isAsterisk() && !i.isStatic())
            .forEach(i -> {
                String qualified = i.getNameAsString();
                imports.put(qualified.substring(qualified.lastIndexOf('.') + 1), qualified);
            });

        List<MethodFacts> methods = new ArrayList<>();
        var constants = new ConstantExtractor(cu);
        for (ClassOrInterfaceDeclaration type : cu.findAll(ClassOrInterfaceDeclaration.class)) {
            // Skip local/anonymous contexts without a stable qualified identity.
            if (type.getFullyQualifiedName().isEmpty()) continue;
            String className = type.getFullyQualifiedName().orElseThrow();
            for (MethodDeclaration method : type.getMethods()) {
                Set<String> known = new LinkedHashSet<>();
                Set<String> unresolved = new LinkedHashSet<>();
                // The check covers annotations explicitly declared on this method OR declaring class.
                for (AnnotationExpr annotation : type.getAnnotations()) {
                    recordAnnotation(annotation, imports, known, unresolved);
                }
                for (AnnotationExpr annotation : method.getAnnotations()) {
                    recordAnnotation(annotation, imports, known, unresolved);
                }
                List<String> calls = method.findAll(MethodCallExpr.class).stream()
                    // Avoid storing arguments or literal values in the general facts index.
                    .map(call -> call.getScope().map(scope -> {
                        if (scope.isNameExpr() || scope.isFieldAccessExpr() && scope.toString().startsWith("this.")) {
                            return scope.toString() + ".";
                        }
                        return "";
                    }).orElse("") + call.getNameAsString())
                    .toList();
                // A bounded syntax tree preserves nesting and operators without
                // exposing comments, full source text, or values that look like secrets.
                List<String> shape = new ArrayList<>();
                boolean shapeComplete = method.getBody().map(body -> appendShape(body, 0, shape)).orElse(false);
                var business = new BusinessFactsExtractor().extract(type, method, imports,
                    cu.getPackageDeclaration().map(p -> p.getNameAsString()+".").orElse(""));
                methods.add(new MethodFacts(
                    className + "#" + method.getSignature().asString(),
                    className,
                    method.getNameAsString(),
                    method.getBegin().map(p -> p.line).orElse(-1),
                    new ArrayList<>(known),
                    new ArrayList<>(unresolved),
                    calls,
                    method.getBody().isPresent(),
                    method.getBody().map(body -> body.findAll(Statement.class).stream()
                        .map(statement -> statement.getClass().getSimpleName())
                        .filter(kind -> !kind.equals("BlockStmt"))
                        .limit(40).toList()).orElse(List.of()),
                    method.getModifiers().stream().map(modifier -> modifier.getKeyword().asString()).toList(),
                    method.getType().asString(),
                    fingerprint(method.toString()),
                    shape,
                    shapeComplete, business.accesses(), business.behavior(), business.accessComplete(), business.complete(),
                    method.getParameters().stream().map(parameter -> parameter.getNameAsString()).toList(),
                    business.behaviorWithValues(), constants.usedBy(type, method), Values.annotations(method)
                ));
            }
        }
        return new SourceFacts(path.toAbsolutePath().normalize().toString(), methods, new DependencyExtractor().extract(cu), null, constants.declared(), Values.code(cu));
    }

    // Large enough for ordinary service methods: past either limit, guards cannot be compared at all.
    private static final int MAX_SHAPE_DEPTH = 20;
    private static final int MAX_SHAPE_NODES = 240;

    private boolean appendShape(Node node, int depth, List<String> shape) {
        if (node instanceof Comment) return true;
        if (depth > MAX_SHAPE_DEPTH || shape.size() >= MAX_SHAPE_NODES) return false;
        String name = node.getClass().getSimpleName();
        if (node instanceof SimpleName n) name += ": " + n.asString();
        else if (node instanceof BinaryExpr expr) name += ": " + expr.getOperator().asString();
        else if (node instanceof UnaryExpr expr) name += ": " + expr.getOperator().asString();
        else if (node instanceof AssignExpr expr) name += ": " + expr.getOperator().asString();
        else if (node instanceof BooleanLiteralExpr expr) name += ": " + expr.getValue();
        // Any other literal shows its value, unless it looks like a secret.
        else name += Values.value(node,Values.SHORT).map(value -> ": " + value).orElse("");
        name = name.substring(0, Math.min(name.length(), 140));
        shape.add("  ".repeat(depth) + name);
        boolean complete = true;
        for (Node child : node.getChildNodes()) {
            if (!appendShape(child, depth + 1, shape)) complete = false;
            if (shape.size() >= MAX_SHAPE_NODES) return false;
        }
        return complete;
    }

    private String fingerprint(String source) {
        try {
            return "sha256:" + HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(source.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void recordAnnotation(
        AnnotationExpr annotation, Map<String, String> imports,
        Set<String> known, Set<String> unresolved
    ) {
        String name = annotation.getNameAsString();
        if (name.contains(".")) {
            known.add(name);
        } else if (imports.containsKey(name)) {
            known.add(imports.get(name));
        } else {
            // No classpath resolver here: wildcard imports, aliases and inherited
            // annotations must not be silently treated as known absence/presence.
            unresolved.add(name);
        }
    }
}
