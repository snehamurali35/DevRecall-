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
    record Result(List<DataAccess> accesses, List<String> behavior, List<String> behaviorWithValues, boolean accessComplete, boolean complete) {}

    Result extract(ClassOrInterfaceDeclaration owner, MethodDeclaration method, Map<String,String> imports, String pkg) {
        if (method.getBody().isEmpty()) return new Result(List.of(),List.of(),List.of(),false,false);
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
        List<String> behavior = new ArrayList<>(), withValues = new ArrayList<>();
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
                    access = access(type,property,write?"WRITE":"READ",kind(call.getScope().orElseThrow(),locals,"accessor-candidate"),node);
                }
            } else if (node instanceof FieldAccessExpr field) {
                access = access(receiver(field.getScope(),node,types,fieldTypes,locals,ownerName),
                    field.getNameAsString(),mode(field),kind(field.getScope(),locals,"field-candidate"),node);
            } else if (node instanceof NameExpr name && fieldTypes.containsKey(name.getNameAsString()) &&
                    !shadowed.contains(name.getNameAsString())) {
                // Own declared field; parameter/local shadows are never treated as that field.
                access = access(ownerName,name.getNameAsString(),mode(name),"declared-field",node);
            }
            if (access != null) {
                if (accesses.size() < ACCESS_LIMIT) accesses.add(access);
                else accessComplete = false;
            }
            String fact = fact(node,false);
            if (fact != null) {
                fact += context(node,false);
                // Do not silently truncate the meaning of a single expression.
                if (fact.length() <= 240 && behavior.size() < BEHAVIOR_LIMIT) {
                    behavior.add(fact);
                    withValues.add(fact(node,true) + context(node,true));
                }
                else complete = false;
            }
        }
        return new Result(accesses,behavior,withValues,accessComplete,complete);
    }

    /** Null when the node says nothing about behavior. */
    private String fact(Node node, boolean values) {
        if (node instanceof IfStmt n) return "Guard: " + redacted(n.getCondition(),values);
        if (node instanceof SwitchStmt n) return "Switch selector: " + redacted(n.getSelector(),values);
        if (node instanceof SwitchEntry n) return "Switch case: " + n.getLabels().stream().map(part -> redacted(part,values)).toList();
        if (node instanceof AssignExpr n) return "Assignment: " + redacted(n,values);
        if (node instanceof VariableDeclarator n && n.getInitializer().isPresent())
            return "Local initialization: " + n.getNameAsString() + " = " + redacted(n.getInitializer().orElseThrow(),values);
        if (node instanceof ReturnStmt n) return "Return: " + n.getExpression().map(part -> redacted(part,values)).orElse("void");
        if (node instanceof ThrowStmt n) return "Throw: " + redacted(n.getExpression(),values);
        if (node instanceof CatchClause n) return "Catch: " + n.getParameter().getType().asString() +
            (n.getBody().getStatements().isEmpty() ? " (empty body)" : "");
        if (node instanceof MethodCallExpr n) return "Invocation: " + redacted(n,values);
        if (node instanceof ConditionalExpr n) return "Conditional expression: " + redacted(n,values);
        if (node instanceof WhileStmt n) return "Loop condition: " + redacted(n.getCondition(),values);
        if (node instanceof ForStmt n) return "Loop condition: " + n.getCompare().map(part -> redacted(part,values)).orElse("not explicit");
        return null;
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
            // For/try-resource variables have narrower scopes than their containing block.
            Node holder = local.getParentNode().flatMap(Node::getParentNode).orElse(null);
            Node scoped = holder instanceof ForStmt || holder instanceof ForEachStmt ? holder
                : holder instanceof TryStmt t ? t.getTryBlock() : local.findAncestor(BlockStmt.class).orElse(null);
            if (scoped == null || !scoped.isAncestorOf(use) ||
                local.getBegin().isEmpty() || use.getBegin().isEmpty() ||
                !local.getBegin().orElseThrow().isBefore(use.getBegin().orElseThrow())) return null;
        }
        return types.get(name);
    }

    /**
     * Variables of or inside a loop or try were not resolved when existing decisions were recorded.
     * The separate kind lets those snapshots be compared without reading the new facts as a code change.
     */
    private String kind(Expression scope, Map<String,VariableDeclarator> locals, String kind) {
        VariableDeclarator local = scope.isNameExpr() ? locals.get(scope.asNameExpr().getNameAsString()) : null;
        return local != null && (local.findAncestor(ForStmt.class).isPresent() || local.findAncestor(ForEachStmt.class).isPresent() ||
            local.findAncestor(TryStmt.class).isPresent()) ? "scoped-" + kind : kind;
    }

    private DataAccess access(String type, String property, String mode, String kind, Node node) {
        if (type == null || !type.matches("[A-Za-z_$][\\w$]*(\\.[A-Za-z_$][\\w$]*)*") ||
                !property.matches("[A-Za-z_$][\\w$]*") || type.length()+property.length()>120) return null;
        Node expression = node;
        Node parent = node.getParentNode().orElse(null);
        if (parent instanceof AssignExpr || parent instanceof UnaryExpr || parent instanceof BinaryExpr || parent instanceof ReturnStmt)
            expression = parent;
        String context = redacted(expression,false);
        String surrounding = context(node,false);
        // Keep the exact data key even when a very large context cannot be supplied.
        boolean fits = context.length()+surrounding.length() <= 110;
        context = fits ? context+surrounding : "(expression/context omitted)";
        return new DataAccess(type+"#"+property,mode,kind,context,fits ? redacted(expression,true)+context(node,true) : context);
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

    private String context(Node node, boolean values) {
        List<String> guards = new ArrayList<>();
        Node child = node;
        for (Node p = child.getParentNode().orElse(null); p != null && !(p instanceof MethodDeclaration); child=p,p=p.getParentNode().orElse(null)) {
            if (p instanceof IfStmt n) {
                if (n.getThenStmt()==child) guards.add("if "+redacted(n.getCondition(),values));
                else if (n.getElseStmt().orElse(null)==child) guards.add("else "+redacted(n.getCondition(),values));
            } else if (p instanceof ForStmt || p instanceof ForEachStmt || p instanceof WhileStmt || p instanceof DoStmt)
                guards.add("loop");
            else if (p instanceof CatchClause) guards.add("catch");
            else if (p instanceof TryStmt n && n.getFinallyBlock().orElse(null)==child) guards.add("finally");
        }
        Collections.reverse(guards);
        return guards.isEmpty() ? "" : " [inside "+String.join(" > ",guards)+"]";
    }

    private String redacted(Node original, boolean values) {
        return Values.render(original,values,Values.SHORT);
    }
}
