package com.devrecall.facts;

import com.devrecall.model.MethodLinks;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.body.ClassOrInterfaceDeclaration;
import com.github.javaparser.ast.body.MethodDeclaration;
import com.github.javaparser.ast.body.VariableDeclarator;
import com.github.javaparser.ast.expr.MethodCallExpr;
import com.github.javaparser.ast.type.Type;
import java.util.*;

/** Deliberately partial: direct calls through explicitly declared fields or parameters. */
public final class DependencyExtractor {
    public List<MethodLinks> extract(CompilationUnit cu) {
        String pkg = cu.getPackageDeclaration().map(p -> p.getNameAsString() + ".").orElse("");
        Map<String,String> imports = new HashMap<>();
        cu.getImports().stream().filter(i -> !i.isAsterisk() && !i.isStatic()).forEach(i -> {
            String name = i.getNameAsString();
            imports.put(name.substring(name.lastIndexOf('.') + 1),name);
        });
        List<MethodLinks> result = new ArrayList<>();
        for (ClassOrInterfaceDeclaration type : cu.findAll(ClassOrInterfaceDeclaration.class)) {
            if (type.getFullyQualifiedName().isEmpty()) continue;
            String owner = type.getFullyQualifiedName().orElseThrow();
            Map<String,String> fields = new HashMap<>();
            type.getFields().forEach(f -> f.getVariables().forEach(v ->
                fields.put(v.getNameAsString(), qualified(v.getType(),pkg,imports))));
            for (MethodDeclaration method : type.getMethods()) {
                Map<String,String> receivers = new HashMap<>(fields);
                method.getParameters().forEach(p -> receivers.put(p.getNameAsString(),
                    qualified(p.getType(),pkg,imports)));
                // Local declarations might shadow a receiver. Omit ambiguous simple-name calls.
                method.findAll(VariableDeclarator.class).forEach(v -> receivers.remove(v.getNameAsString()));
                method.getBody().ifPresent(b -> b.findAll(com.github.javaparser.ast.body.Parameter.class)
                    .forEach(p -> receivers.remove(p.getNameAsString())));
                List<MethodLinks.CallReference> calls = new ArrayList<>();
                for (MethodCallExpr call : method.findAll(MethodCallExpr.class)) {
                    if (call.findAncestor(MethodDeclaration.class).orElse(null) != method) continue;
                    String target = call.getScope().map(scope -> {
                        if (scope.isNameExpr()) return receivers.get(scope.asNameExpr().getNameAsString());
                        if (scope.isFieldAccessExpr() && scope.asFieldAccessExpr().getScope().isThisExpr())
                            return fields.get(scope.asFieldAccessExpr().getNameAsString());
                        // Unqualified/self calls may be inherited or statically imported:
                        // only retain explicitly qualified field/parameter calls in v1.
                        return null;
                    }).orElse(null);
                    if (target != null) calls.add(new MethodLinks.CallReference(
                        target,call.getNameAsString(),call.getArguments().size()));
                }
                result.add(new MethodLinks(owner + "#" + method.getSignature().asString(),owner,
                    method.getNameAsString(),method.getParameters().size(),
                    method.getParameters().stream().anyMatch(p -> p.isVarArgs()),calls));
            }
        }
        return result;
    }

    private String qualified(Type type, String pkg, Map<String,String> imports) {
        if (!type.isClassOrInterfaceType()) return null;
        String name = type.asClassOrInterfaceType().getNameWithScope();
        int dot = name.indexOf('.');
        if (dot < 0) return imports.getOrDefault(name,pkg + name);
        String prefix = name.substring(0,dot);
        if (imports.containsKey(prefix)) return imports.get(prefix) + name.substring(dot);
        // Fully qualified spelling; nested same-package names are intentionally not guessed.
        return name;
    }
}
