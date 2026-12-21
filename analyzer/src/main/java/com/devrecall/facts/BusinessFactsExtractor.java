package com.devrecall.facts;

import com.devrecall.model.DataAccess;
import com.github.javaparser.ast.Node;
import com.github.javaparser.ast.body.*;
import com.github.javaparser.ast.expr.*;
import com.github.javaparser.ast.stmt.*;
import com.github.javaparser.ast.type.Type;
import java.util.*;

/** Bounded lexical evidence for arbitrary business logic, without exposing literal secrets or raw source. */
final class BusinessFactsExtractor {
    static final int ACCESS_LIMIT = 160;
    static final int BEHAVIOR_LIMIT = 80;
    record Result(List<DataAccess> accesses, List<String> behavior, boolean accessComplete, boolean complete) {}

    Result extract(ClassOrInterfaceDeclaration owner, MethodDeclaration method, Map<String,String> imports, String pkg) {
        if (method.getBody().isEmpty()) return new Result(List.of(),List.of(),false,false);
        String ownerName = owner.getFullyQualifiedName().orElseThrow();
        Map<String,String> fieldTypes = new HashMap<>();
        owner.getFields().forEach(f -> f.getVariables().forEach(v -> fieldTypes.put(v.getNameAsString(), qualified(v.getType(),imports,pkg))));
        Map<String,String> types = new HashMap<>(fieldTypes);
        Set<String> shadowed = new HashSet<>();
        Map<String,Integer> declarations = new HashMap<>();
        method.getParameters().forEach(p -> {
            shadowed.add(p.getNameAsString());
            types.put(p.getNameAsString(),qualified(p.getType(),imports,pkg));
            declarations.merge(p.getNameAsString(),1,Integer::sum);
        });
        // Locals may be scoped or shadowed; use an explicit unique declaration only.
        // Do not infer var, generic type variables, chained receivers, or return types.
        method.findAll(VariableDeclarator.class).stream().filter(v -> belongs(v,method)).forEach(v -> {
            String name = v.getNameAsString();
            shadowed.add(name);
            declarations.merge(name,1,Integer::sum);
            types.put(name,qualified(v.getType(),imports,pkg));
        });
        method.getBody().orElseThrow().findAll(Parameter.class).forEach(p -> {
            shadowed.add(p.getNameAsString());
            types.remove(p.getNameAsString());
        });
        declarations.forEach((n,count) -> { if (count > 1) types.remove(n); });
        // A local declaration is only usable after its declaration, not outside its lexical block.
        Map<String,VariableDeclarator> locals = new HashMap<>();
        method.findAll(VariableDeclarator.class).stream().filter(v -> belongs(v,method) &&
            declarations.getOrDefault(v.getNameAsString(),0) == 1).forEach(v -> locals.put(v.getNameAsString(),v));
        List<DataAccess> accesses = new ArrayList<>();
        List<String> behavior = new ArrayList<>();
        boolean complete = true, accessComplete = true;
        for (Node node : method.getBody().orElseThrow().findAll(Node.class)) {
            if (!belongs(node,method)) { complete=false; accessComplete=false; continue; }
            DataAccess access = null;
            if (node instanceof MethodCallExpr call && call.getScope().isPresent()) {
                String type = receiver(call.getScope().orElseThrow(), node, types, fieldTypes, locals, ownerName);
                String name = call.getNameAsString();
                String prefix = name.startsWith("get") ? "get" : name.startsWith("is") ? "is" : name.startsWith("set") ? "set" : "";
                boolean write = prefix.equals("set");
                if (!Set.of("getClass","isEmpty","isPresent").contains(name) && !prefix.isEmpty() && name.length() > prefix.length() && Character.isUpperCase(name.charAt(prefix.length())) &&
                        call.getArguments().size() == (write ? 1 : 0)) {
                    String property = name.substring(prefix.length());
                    property = property.length()>1 && Character.isUpperCase(property.charAt(1)) ? property :
                        Character.toLowerCase(property.charAt(0)) + property.substring(1);
                    access = access(type,property,write?"WRITE":"READ","accessor-candidate",node);
                }
            } else if (node instanceof FieldAccessExpr field) {
                access = access(receiver(field.getScope(),node,types,fieldTypes,locals,ownerName),
                    field.getNameAsString(),mode(field),"field-candidate",node);
            } else if (node instanceof NameExpr name && fieldTypes.containsKey(name.getNameAsString()) &&
                    !shadowed.contains(name.getNameAsString())) {
                // Own declared field; parameter/local shadows are never treated as that field.
                access = access(ownerName,name.getNameAsString(),mode(name),"declared-field",node);
            }
            if (access != null) {
                if (accesses.size() < ACCESS_LIMIT) accesses.add(access);
                else accessComplete = false;
            }
            String fact = null;
            if (node instanceof IfStmt n) fact = "Guard: " + redacted(n.getCondition());
            else if (node instanceof SwitchStmt n) fact = "Switch selector: " + redacted(n.getSelector());
            else if (node instanceof SwitchEntry n) fact = "Switch case: " + n.getLabels().stream().map(this::redacted).toList();
            else if (node instanceof AssignExpr n) fact = "Assignment: " + redacted(n);
            else if (node instanceof VariableDeclarator n && n.getInitializer().isPresent())
                fact = "Local initialization: " + n.getNameAsString() + " = " + redacted(n.getInitializer().orElseThrow());
            else if (node instanceof ReturnStmt n) fact = "Return: " + n.getExpression().map(this::redacted).orElse("void");
            else if (node instanceof ThrowStmt n) fact = "Throw: " + redacted(n.getExpression());
            else if (node instanceof CatchClause n) fact = "Catch: " + n.getParameter().getType().asString() +
                (n.getBody().getStatements().isEmpty() ? " (empty body)" : "");
            else if (node instanceof MethodCallExpr n) fact = "Invocation: " + redacted(n);
            else if (node instanceof ConditionalExpr n) fact = "Conditional expression: " + redacted(n);
            else if (node instanceof WhileStmt n) fact = "Loop condition: " + redacted(n.getCondition());
            else if (node instanceof ForStmt n) fact = "Loop condition: " + n.getCompare().map(this::redacted).orElse("not explicit");
            if (fact != null) {
                fact += context(node);
                // Do not silently truncate the meaning of a single expression.
                if (fact.length() <= 240 && behavior.size() < BEHAVIOR_LIMIT) behavior.add(fact);
                else complete = false;
            }
        }
        return new Result(accesses,behavior,accessComplete,complete);
    }

    private boolean belongs(Node node, MethodDeclaration method) {
        // Avoid treating nested lambda or anonymous/local class bodies as execution of the enclosing method.
        for (Node parent = node; parent != null && parent != method; parent = parent.getParentNode().orElse(null)) {
            if (parent instanceof LambdaExpr || parent instanceof ClassOrInterfaceDeclaration ||
                parent instanceof ObjectCreationExpr c && c.getAnonymousClassBody().isPresent() ||
                parent instanceof MethodDeclaration) return false;
        }
        return node.findAncestor(MethodDeclaration.class).orElse(null) == method;
    }

    private String qualified(Type type, Map<String,String> imports, String pkg) {
        if (!type.isClassOrInterfaceType()) return null;
        String name = type.asClassOrInterfaceType().getNameWithScope();
        if (name.length() == 1 || name.equals("var")) return null;
        int dot = name.indexOf('.');
        if (dot < 0) return imports.getOrDefault(name,pkg+name);
        String first = name.substring(0,dot);
        return imports.containsKey(first) ? imports.get(first)+name.substring(dot) : name;
    }

    private String receiver(Expression scope, Node use, Map<String,String> types, Map<String,String> fields,
                            Map<String,VariableDeclarator> locals, String owner) {
        if (scope.isThisExpr() && scope.asThisExpr().getTypeName().isEmpty()) return owner;
        if (scope.isFieldAccessExpr() && scope.asFieldAccessExpr().getScope().isThisExpr())
            return fields.get(scope.asFieldAccessExpr().getNameAsString());
        if (!scope.isNameExpr()) return null;
        String name = scope.asNameExpr().getNameAsString();
        VariableDeclarator local = locals.get(name);
        if (local != null) {
            var block = local.findAncestor(BlockStmt.class);
            if (block.isEmpty() || !block.get().isAncestorOf(use) ||
                local.getBegin().isEmpty() || use.getBegin().isEmpty() ||
                !local.getBegin().orElseThrow().isBefore(use.getBegin().orElseThrow())) return null;
            // For/try-resource variables have narrower scopes than their containing block.
            if (local.findAncestor(ForStmt.class).isPresent() || local.findAncestor(ForEachStmt.class).isPresent() ||
                local.findAncestor(TryStmt.class).isPresent()) return null;
        }
        return types.get(name);
    }

    private DataAccess access(String type, String property, String mode, String kind, Node node) {
        if (type == null || !type.matches("[A-Za-z_$][\\w$]*(\\.[A-Za-z_$][\\w$]*)*") ||
                !property.matches("[A-Za-z_$][\\w$]*") || type.length()+property.length()>120) return null;
        Node expression = node;
        Node parent = node.getParentNode().orElse(null);
        if (parent instanceof AssignExpr || parent instanceof UnaryExpr || parent instanceof BinaryExpr || parent instanceof ReturnStmt)
            expression = parent;
        String context = redacted(expression);
        String surrounding = context(node);
        // Keep the exact data key even when a very large context cannot be supplied.
        context = context.length()+surrounding.length() <= 110 ? context+surrounding : "(expression/context omitted)";
        return new DataAccess(type+"#"+property,mode,kind,context);
    }

    private String mode(Expression expr) {
        Node parent = expr.getParentNode().orElse(null);
        if (parent instanceof AssignExpr a && a.getTarget() == expr)
            return a.getOperator() == AssignExpr.Operator.ASSIGN ? "WRITE" : "READ_WRITE";
        if (parent instanceof UnaryExpr u && switch(u.getOperator()) {
            case POSTFIX_DECREMENT, POSTFIX_INCREMENT, PREFIX_DECREMENT, PREFIX_INCREMENT -> true;
            default -> false;
        }) return "READ_WRITE";
        return "READ";
    }

    private String context(Node node) {
        List<String> guards = new ArrayList<>();
        Node child = node;
        for (Node p = child.getParentNode().orElse(null); p != null && !(p instanceof MethodDeclaration); child=p,p=p.getParentNode().orElse(null)) {
            if (p instanceof IfStmt n) {
                if (n.getThenStmt()==child) guards.add("if "+redacted(n.getCondition()));
                else if (n.getElseStmt().orElse(null)==child) guards.add("else "+redacted(n.getCondition()));
            } else if (p instanceof ForStmt || p instanceof ForEachStmt || p instanceof WhileStmt || p instanceof DoStmt)
                guards.add("loop");
            else if (p instanceof CatchClause) guards.add("catch");
            else if (p instanceof TryStmt n && n.getFinallyBlock().orElse(null)==child) guards.add("finally");
        }
        Collections.reverse(guards);
        return guards.isEmpty() ? "" : " [inside "+String.join(" > ",guards)+"]";
    }

    private String redacted(Node original) {
        Node copy = original.clone();
        for (Node node : copy.findAll(Node.class)) {
            node.removeComment();
            for (var comment : new ArrayList<>(node.getOrphanComments())) node.removeOrphanComment(comment);
        }
        if (copy instanceof LiteralExpr && !(copy instanceof BooleanLiteralExpr) && !(copy instanceof NullLiteralExpr))
            return "REDACTED_LITERAL";
        for (LiteralExpr literal : copy.findAll(LiteralExpr.class))
            if (!(literal instanceof BooleanLiteralExpr) && !(literal instanceof NullLiteralExpr))
                literal.replace(new NameExpr("REDACTED_LITERAL"));
        // No raw nested anonymous/lambda implementations in snippets.
        if (!copy.findAll(LambdaExpr.class).isEmpty() ||
                copy.findAll(ObjectCreationExpr.class).stream().anyMatch(n->n.getAnonymousClassBody().isPresent()))
            return "(nested implementation omitted)";
        return copy.toString().replaceAll("\\s+"," ").trim();
    }
}
