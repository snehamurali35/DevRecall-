package com.devrecall.facts;

import com.devrecall.model.ConstantUse;
import com.devrecall.model.ValueConstant;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.body.*;
import com.github.javaparser.ast.expr.*;
import java.util.*;

/** Number and text constants a file declares, and the constants each method reads. Names are candidates, not resolved symbols. */
final class ConstantExtractor {
    private static final int MAX_USES = 12;
    private final Map<String,String> imports = new HashMap<>();
    private final Map<String,String> staticImports = new HashMap<>();
    private final Map<String,String> values = new LinkedHashMap<>();
    private final List<ValueConstant> declared = new ArrayList<>();
    private final String pkg;

    ConstantExtractor(CompilationUnit cu) {
        pkg = cu.getPackageDeclaration().map(p -> p.getNameAsString() + ".").orElse("");
        cu.getImports().stream().filter(i -> !i.isAsterisk()).forEach(i -> {
            String name = i.getNameAsString();
            int dot = name.lastIndexOf('.');
            if (dot < 0) return;
            if (i.isStatic()) staticImports.put(name.substring(dot + 1), name.substring(0,dot) + "#" + name.substring(dot + 1));
            else imports.put(name.substring(dot + 1), name);
        });
        for (ClassOrInterfaceDeclaration type : cu.findAll(ClassOrInterfaceDeclaration.class)) {
            String owner = type.getFullyQualifiedName().orElse(null);
            if (owner == null) continue;
            for (FieldDeclaration field : type.getFields()) {
                // A field that can be reassigned does not have one value.
                if (!field.isFinal() && !type.isInterface()) continue;
                for (VariableDeclarator variable : field.getVariables()) {
                    variable.getInitializer().flatMap(initial -> Values.declared(initial,Values.SHORT)).ifPresent(value -> {
                        String key = owner + "#" + variable.getNameAsString();
                        values.put(key,value);
                        declared.add(new ValueConstant(key,value,variable.getBegin().map(p -> p.line).orElse(-1)));
                    });
                }
            }
        }
    }

    List<ValueConstant> declared() { return declared; }

    List<ConstantUse> usedBy(ClassOrInterfaceDeclaration owner, MethodDeclaration method) {
        String ownerName = owner.getFullyQualifiedName().orElseThrow();
        Set<String> local = new HashSet<>();
        method.findAll(Parameter.class).forEach(p -> local.add(p.getNameAsString()));
        method.findAll(VariableDeclarator.class).forEach(v -> local.add(v.getNameAsString()));
        Map<String,ConstantUse> uses = new LinkedHashMap<>();
        method.getBody().ifPresent(body -> {
            for (Expression expression : body.findAll(Expression.class)) {
                String name = null, key = null;
                if (expression instanceof NameExpr simple && !local.contains(simple.getNameAsString())) {
                    name = simple.getNameAsString();
                    key = values.containsKey(ownerName + "#" + name) ? ownerName + "#" + name : staticImports.get(name);
                } else if (expression instanceof FieldAccessExpr field) {
                    name = field.toString().replaceFirst("^this\\.","");
                    if (field.getScope().isThisExpr()) key = values.containsKey(ownerName + "#" + name) ? ownerName + "#" + name : null;
                    else if (field.getScope() instanceof NameExpr scope && field.getNameAsString().matches("[A-Z][A-Z0-9_]*") &&
                            Character.isUpperCase(scope.getNameAsString().charAt(0)))
                        key = imports.getOrDefault(scope.getNameAsString(),pkg + scope.getNameAsString()) + "#" + field.getNameAsString();
                }
                if (key != null && uses.size() < MAX_USES) uses.putIfAbsent(name,new ConstantUse(name,key,values.get(key)));
            }
        });
        return List.copyOf(uses.values());
    }
}
