package com.devrecall.facts;

import com.github.javaparser.ast.Node;
import com.github.javaparser.ast.body.*;
import com.github.javaparser.ast.expr.*;
import com.github.javaparser.ast.stmt.ReturnStmt;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import java.util.regex.Pattern;

/**
 * How number and text values are written in facts. A value that looks like a secret stays hidden, because
 * facts are saved in decisions.json, which may be committed.
 */
final class Values {
    static final int SHORT = 48;
    static final int LONG = 200;
    private static final int CODE = 40000;
    private static final String HIDDEN = "REDACTED_LITERAL";
    private static final Set<String> DECIMAL_TYPES = Set.of("BigDecimal","BigInteger");
    private static final Pattern SECRET_NAME = Pattern.compile("(^|_)(password|passwd|pwd|passphrase|passcode|secret|secrets|credential|credentials|" +
        "apikey|(api|access|private|client|auth|signing|encryption)_key)(_|$)|(^|_)token$");
    /** Paging positions are not credentials. */
    private static final Pattern PAGING_TOKEN = Pattern.compile("(^|_)(next|previous|page|paging|continuation|cursor|sync|start|resume)_token$");
    private static final Pattern SECRET_VALUE = Pattern.compile("^(sk-|sk_|pk_|rk_|AKIA|ASIA|ghp_|gho_|github_pat_|glpat-|xox[a-z]-|AIza|eyJ)\\S{8,}|-----BEGIN|" +
        "://[^/\\s:@]+:[^@\\s]+@|(?i:(password|passwd|pwd|secret|token|api[_-]?key)\\s*[=:]\\s*[^\\s${:?]+)|(?i:^Bearer\\s+\\S{8,})");

    private Values() {}

    /** The value as shown in facts, or empty when it is hidden or not a number or text. */
    static Optional<String> value(Node node, int limit) {
        if (node instanceof IntegerLiteralExpr || node instanceof LongLiteralExpr || node instanceof DoubleLiteralExpr) {
            // One spelling per value, so 1_000 and 1000L are not reported as a change.
            String text = ((LiteralStringValueExpr) node).getValue().replace("_","");
            String number = text.matches("0[xXbB].*") ? text.replaceAll("[lL]$","") : text.replaceAll("[lLfFdD]$","");
            return secretContext(node) ? Optional.empty() : Optional.of(number);
        }
        if (!(node instanceof StringLiteralExpr || node instanceof TextBlockLiteralExpr || node instanceof CharLiteralExpr)) return Optional.empty();
        String text = ((LiteralStringValueExpr) node).getValue();
        if (secretContext(node) || secretValue(text)) return Optional.empty();
        // new BigDecimal("0.20") is how Java code writes an exact number.
        if (text.matches("-?\\d{1,18}(\\.\\d{1,18})?") && node.getParentNode().orElse(null) instanceof ObjectCreationExpr created &&
                DECIMAL_TYPES.contains(created.getType().getNameAsString())) return Optional.of(text);
        return Optional.of(quoted(text,node instanceof CharLiteralExpr ? "'" : "\"",limit));
    }

    /** The expression in one line. Hidden literals, and all literals when values is false, become a placeholder. */
    static String render(Node original, boolean values, int limit) {
        // Asked before cloning: whether a value is a secret depends on what surrounds it.
        if (isValue(original)) return values ? value(original,limit).orElse(HIDDEN) : HIDDEN;
        List<String> shown = original.findAll(LiteralExpr.class).stream().filter(Values::isValue)
            .map(literal -> values ? value(literal,limit).orElse(HIDDEN) : HIDDEN).toList();
        Node copy = original.clone();
        for (Node node : copy.findAll(Node.class)) {
            node.removeComment();
            for (var comment : new ArrayList<>(node.getOrphanComments())) node.removeOrphanComment(comment);
        }
        Iterator<String> next = shown.iterator();
        for (LiteralExpr literal : copy.findAll(LiteralExpr.class)) if (isValue(literal)) literal.replace(new NameExpr(next.next()));
        // No raw nested anonymous/lambda implementations in snippets.
        if (!copy.findAll(LambdaExpr.class).isEmpty() ||
                copy.findAll(ObjectCreationExpr.class).stream().anyMatch(n->n.getAnonymousClassBody().isPresent()))
            return "(nested implementation omitted)";
        return copy.toString().replaceAll("\\s+"," ").trim();
    }

    /** Readable code for the local model. Hides the same values as facts do, and comments that hold one. */
    static String code(Node original) {
        Node copy = original.clone();
        List<LiteralExpr> from = original.findAll(LiteralExpr.class), to = copy.findAll(LiteralExpr.class);
        for (int i = 0; i < to.size(); i++) if (isValue(from.get(i))) to.get(i).replace(new NameExpr(value(from.get(i),LONG).orElse(HIDDEN)));
        for (Node node : copy.findAll(Node.class)) {
            if (node.getComment().filter(comment -> secretValue(comment.getContent())).isPresent()) node.removeComment();
            for (var comment : new ArrayList<>(node.getOrphanComments())) if (secretValue(comment.getContent())) node.removeOrphanComment(comment);
        }
        String text = copy.toString();
        return text.length() <= CODE ? text : text.substring(0,CODE);
    }

    /** What a constant is declared with: a literal, a negative number, joined texts, or a decimal made from a literal. */
    static Optional<String> declared(Expression expression, int limit) {
        if (expression instanceof UnaryExpr unary && unary.getOperator() == UnaryExpr.Operator.MINUS)
            return value(unary.getExpression(),limit).map(number -> "-" + number);
        if (expression instanceof ObjectCreationExpr created && created.getArguments().size() == 1 &&
                DECIMAL_TYPES.contains(created.getType().getNameAsString())) return value(created.getArgument(0),limit);
        if (expression instanceof MethodCallExpr call && call.getNameAsString().equals("valueOf") && call.getArguments().size() == 1 &&
                call.getScope().map(scope -> DECIMAL_TYPES.contains(scope.toString())).orElse(false)) return declared(call.getArgument(0),limit);
        if (expression instanceof BinaryExpr) return joined(expression)
            .filter(text -> !secretContext(expression) && !secretValue(text)).map(text -> quoted(text,"\"",limit));
        return value(expression,limit);
    }

    /** Annotation settings such as Query("select ...") or Retryable(maxAttempts = 3), on the method or a parameter. */
    static List<String> annotations(MethodDeclaration method) {
        List<String> out = new ArrayList<>();
        method.getAnnotations().forEach(annotation -> settings(annotation).ifPresent(out::add));
        for (Parameter parameter : method.getParameters())
            parameter.getAnnotations().forEach(annotation -> settings(annotation).ifPresent(text -> out.add(parameter.getNameAsString() + ": " + text)));
        return out.stream().limit(12).toList();
    }

    private static Optional<String> settings(AnnotationExpr annotation) {
        if (annotation.getNameAsString().equals("SuppressWarnings")) return Optional.empty();
        if (annotation instanceof SingleMemberAnnotationExpr single)
            return Optional.of(annotation.getNameAsString() + "(" + setting(single.getMemberValue()) + ")");
        if (annotation instanceof NormalAnnotationExpr normal && !normal.getPairs().isEmpty())
            return Optional.of(annotation.getNameAsString() + "(" + String.join(", ",normal.getPairs().stream()
                .map(pair -> pair.getNameAsString() + " = " + setting(pair.getValue())).toList()) + ")");
        return Optional.empty();
    }

    private static String setting(Expression value) {
        return declared(value,LONG).orElseGet(() -> render(value,true,LONG));
    }

    private static boolean isValue(Node node) {
        return node instanceof LiteralExpr && !(node instanceof BooleanLiteralExpr) && !(node instanceof NullLiteralExpr);
    }

    private static Optional<String> joined(Expression expression) {
        if (expression instanceof StringLiteralExpr || expression instanceof TextBlockLiteralExpr)
            return Optional.of(((LiteralStringValueExpr) expression).getValue());
        if (expression instanceof EnclosedExpr inner) return joined(inner.getInner());
        if (expression instanceof BinaryExpr sum && sum.getOperator() == BinaryExpr.Operator.PLUS)
            return joined(sum.getLeft()).flatMap(left -> joined(sum.getRight()).map(right -> left + right));
        return Optional.empty();
    }

    /** One line that later steps can split safely. A mark at the end keeps two different long texts different. */
    private static String quoted(String text, String quote, int limit) {
        String shown = text.replaceAll("\\s+"," ").trim();
        if (limit == SHORT) shown = shown.replaceAll("[?`|\u00b7]","_");
        if (shown.length() > limit) shown = shown.substring(0,limit - 8);
        return quote + (shown.equals(text) || shown.equals(text.replaceAll("\\s+"," ").trim()) ? shown : shown + "\u2026#" + mark(text)) + quote;
    }

    private static String mark(String text) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest).substring(0,6);
        } catch (NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private static boolean secretValue(String text) {
        if (SECRET_VALUE.matcher(text).find()) return true;
        if (text.matches("\\S*") && text.matches(".*\\d.*") && text.matches("(?i).*(passw|secret).*")) return true;
        // Keys are long, have no spaces and mix letters with many digits.
        return text.matches("[A-Za-z0-9+/=_-]{24,}") && text.matches(".*[A-Za-z].*") && text.replaceAll("\\D","").length() >= 4;
    }

    private static boolean secretName(String name) {
        String snake = name.replaceAll("([a-z0-9])([A-Z])","$1_$2").replaceAll("[^A-Za-z0-9]+","_").replaceAll("^_|_$","").toLowerCase(Locale.ROOT);
        return SECRET_NAME.matcher(snake).find() && !PAGING_TOKEN.matcher(snake).find();
    }

    /** Is the literal assigned to, compared with, passed as or returned as something named like a secret? */
    private static boolean secretContext(Node literal) {
        Node node = literal;
        for (Node parent = node.getParentNode().orElse(null); parent != null; node = parent, parent = parent.getParentNode().orElse(null)) {
            final Node child = node;
            if (parent instanceof VariableDeclarator variable) return secretName(variable.getNameAsString());
            if (parent instanceof AssignExpr assign) return secretName(assign.getTarget().toString());
            if (parent instanceof MemberValuePair pair) return secretName(pair.getNameAsString());
            if (parent instanceof ReturnStmt) return parent.findAncestor(MethodDeclaration.class).map(m -> secretName(m.getNameAsString())).orElse(false);
            if (parent instanceof BinaryExpr binary && binary.getOperator() != BinaryExpr.Operator.PLUS)
                return secretName((binary.getLeft() == child ? binary.getRight() : binary.getLeft()).toString().replaceAll("\\(\\)$",""));
            if (parent instanceof MethodCallExpr call) {
                int at = call.getArguments().indexOf(child);
                boolean before = at > 0 && secretName(call.getArgument(at - 1).toString());
                if (at < 0) return call.getArguments().stream().anyMatch(argument -> secretName(argument.toString().replaceAll("\\(\\)$","")));
                boolean compares = call.getNameAsString().matches("equals|equalsIgnoreCase|contentEquals|compareTo|matches");
                return before || (compares ? call.getScope().map(scope -> secretName(scope.toString().replaceAll("\\(\\)$",""))).orElse(false)
                    // getHeader("token") names a value; setToken("...") sets one.
                    : !call.getNameAsString().startsWith("get") && secretName(call.getNameAsString()));
            }
            if (parent instanceof ObjectCreationExpr created) {
                int at = created.getArguments().indexOf(child);
                if (secretName(created.getType().getNameAsString()) || at > 0 && secretName(created.getArgument(at - 1).toString())) return true;
                if (!DECIMAL_TYPES.contains(created.getType().getNameAsString())) return false;
            } else if (!(parent instanceof Expression)) return false;
        }
        return false;
    }
}
