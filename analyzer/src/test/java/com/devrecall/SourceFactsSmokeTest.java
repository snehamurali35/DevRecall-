package com.devrecall;

import com.devrecall.detector.MultiplePersistenceCallsDetector;
import com.devrecall.facts.SourceFactsExtractor;
import com.devrecall.model.*;
import com.github.javaparser.StaticJavaParser;
import java.nio.file.Path;

public class SourceFactsSmokeTest {
    public static void main(String[] args) {
        Path path = Path.of("OrderService.java");
        String source = """
            package demo;
            import org.springframework.transaction.annotation.Transactional;
            class OrderService {
                @Transactional void createOrder(String id) {
                    orderRepository.save(id);
                    auditRepository.save(id);
                }
            }
            """;
        var cu = StaticJavaParser.parse(source);
        var before = new SourceFactsExtractor().extract(cu, path).methods().getFirst();
        if (!before.annotations().contains("org.springframework.transaction.annotation.Transactional"))
            throw new AssertionError("Explicit annotation not extracted");
        if (new MultiplePersistenceCallsDetector().detect(cu, path).size() != 1)
            throw new AssertionError("Candidate writes not detected");
        var after = new SourceFactsExtractor().extract(StaticJavaParser.parse(
            source.replace("@Transactional ", "")), path).methods().getFirst();
        if (!before.symbol().equals(after.symbol()) || !after.annotations().isEmpty())
            throw new AssertionError("Annotation removal must preserve the method symbol");
        var classLevel = new SourceFactsExtractor().extract(StaticJavaParser.parse(
            source.replace("@Transactional ", "").replace("class OrderService", "@Transactional class OrderService")), path).methods().getFirst();
        if (classLevel.annotations().isEmpty()) throw new AssertionError("Declaring class annotation missing");
        if (!before.hasBody() || before.bodyFingerprint().isEmpty() ||
                !before.statementKinds().contains("ExpressionStmt")) {
            throw new AssertionError("Generic method structure missing");
        }
        if (before.bodyFingerprint().equals(after.bodyFingerprint())) {
            throw new AssertionError("Source change did not update fingerprint");
        }
        if (!before.semanticShapeComplete() || before.semanticShape().stream().noneMatch(f -> f.contains("SimpleName: save"))) {
            throw new AssertionError("Redacted method shape missing");
        }
        var redacted = new SourceFactsExtractor().extract(StaticJavaParser.parse(
            "class Redacted { void f() { if (true) send(\"PRIVATE_LITERAL\"); } }"), path)
            .methods().getFirst();
        // Values are shown for review; the facts that decide whether a method changed keep the old form.
        if (redacted.semanticShape().stream().noneMatch(f -> f.endsWith("StringLiteralExpr: \"PRIVATE_LITERAL\"")) ||
            redacted.behaviorFacts().stream().anyMatch(f -> f.contains("PRIVATE_LITERAL"))) {
            throw new AssertionError("Text value missing from the shape, or present in the masked facts");
        }
        var workflow = new SourceFactsExtractor().extract(StaticJavaParser.parse("""
            package demo;
            class Membership {
                boolean active;
                boolean isActive() { return active; }
                void setActive(boolean active) { this.active = active; }
            }
            class Policy {
                void disable(Membership member) { member.setActive(false); }
                boolean allowed(Membership member) { return member.isActive(); }
                double price(double base, double discount, double tax) {
                    double subtotal = base - discount;
                    return subtotal * tax;
                }
                void each(java.util.List<Membership> all) {
                    for (Membership m : all) { if (m.isActive()) count(m); }
                    m.isActive();
                }
                void redact(Membership member) {
                    if (member.isActive()) notify("PRIVATE_LITERAL");
                }
            }
            """),path);
        var disable = workflow.methods().stream().filter(m -> m.methodName().equals("disable")).findFirst().orElseThrow();
        var allowed = workflow.methods().stream().filter(m -> m.methodName().equals("allowed")).findFirst().orElseThrow();
        var price = workflow.methods().stream().filter(m -> m.methodName().equals("price")).findFirst().orElseThrow();
        var privacy = workflow.methods().stream().filter(m -> m.methodName().equals("redact")).findFirst().orElseThrow();
        if (disable.dataAccesses().stream().noneMatch(a -> a.key().equals("demo.Membership#active") && a.mode().equals("WRITE")) ||
            allowed.dataAccesses().stream().noneMatch(a -> a.key().equals("demo.Membership#active") && a.mode().equals("READ")))
            throw new AssertionError("Cross-method property candidates missing");
        if (price.behaviorFacts().stream().noneMatch(f -> f.contains("base - discount")) ||
            price.behaviorFacts().stream().noneMatch(f -> f.contains("subtotal * tax")))
            throw new AssertionError("Calculation facts missing");
        if (privacy.behaviorFacts().stream().anyMatch(f -> f.contains("PRIVATE_LITERAL")) ||
            privacy.dataAccesses().stream().anyMatch(a -> a.context().contains("PRIVATE_LITERAL")))
            throw new AssertionError("Business facts leaked a literal");
        var setter = workflow.methods().stream().filter(m -> m.methodName().equals("setActive")).findFirst().orElseThrow();
        if (setter.dataAccesses().stream().noneMatch(a -> a.key().equals("demo.Membership#active") && a.mode().equals("WRITE")))
            throw new AssertionError("Explicit this-field write missing");
        var each = workflow.methods().stream().filter(m -> m.methodName().equals("each")).findFirst().orElseThrow();
        if (each.dataAccesses().stream().filter(a -> a.key().equals("demo.Membership#active") &&
                a.kind().equals("scoped-accessor-candidate")).count() != 1)
            throw new AssertionError("A loop variable must resolve inside its loop and nowhere else");
        var limits = new SourceFactsExtractor().extract(StaticJavaParser.parse("""
            package demo;
            import static demo.Rates.TAX;
            class Limits {
                static final int MAX = 1_000;
                private final java.math.BigDecimal rate = new BigDecimal("0.20");
                static final String REGION = "EU" + "-1";
                static final String API_KEY = "HIDEME1";
                int counter = 7;
                boolean allows(int size, String role) {
                    if (size > 50L && role.equals("ADMIN")) throw new IllegalStateException("a | b?");
                    return size <= MAX && size < Paging.MAX_PAGE && counter < TAX && role != REGION;
                }
                @Query("select n from Note n where n.owner = ?1 " + "order by n.id")
                @Retryable(maxAttempts = 3)
                void find(@Max(100) int limit) {}
                void connect(String password, String nextToken) {
                    client.connect("url", "hideme-password123");
                    client.setPassword("HIDEME2");
                    if (password.equals("HIDEME3") || "HIDEME4".equals(user.getSecret())) return;
                    config.put("apiKey", "HIDEME5");
                    config.put("url", "https://me:HIDEME6@host");
                    String token = ("HIDEME7");
                    client.send("sk-HIDEME8abcdefgh");
                    if (nextToken.equals("START")) client.getHeader("token");
                }
            }
            """),path);
        if (!limits.constants().stream().map(c -> c.key() + "=" + c.value()).toList().equals(java.util.List.of(
                "demo.Limits#MAX=1000","demo.Limits#rate=0.20","demo.Limits#REGION=\"EU-1\"")))
            throw new AssertionError("Constants: " + limits.constants());
        var allows = limits.methods().getFirst();
        if (!allows.constants().stream().map(c -> c.name() + ":" + c.key() + ":" + c.value()).toList().equals(java.util.List.of(
                "MAX:demo.Limits#MAX:1000","Paging.MAX_PAGE:demo.Paging#MAX_PAGE:null","TAX:demo.Rates#TAX:null","REGION:demo.Limits#REGION:\"EU-1\"")))
            throw new AssertionError("Constants used: " + allows.constants());
        if (!allows.behaviorWithValues().getFirst().equals("Guard: size > 50 && role.equals(\"ADMIN\")") ||
            !allows.behaviorFacts().getFirst().equals("Guard: size > REDACTED_LITERAL && role.equals(REDACTED_LITERAL)") ||
            allows.behaviorWithValues().stream().noneMatch(text -> text.contains("\"a _ b_\u2026#")) ||
            allows.semanticShape().stream().noneMatch(line -> line.trim().equals("LongLiteralExpr: 50")) ||
            allows.semanticShape().stream().noneMatch(line -> line.trim().equals("StringLiteralExpr: \"ADMIN\"")))
            throw new AssertionError("Values: " + allows);
        if (!limits.methods().get(1).annotationValues().equals(java.util.List.of(
                "Query(\"select n from Note n where n.owner = ?1 order by n.id\")","Retryable(maxAttempts = 3)","limit: Max(100)")))
            throw new AssertionError("Annotation values: " + limits.methods().get(1).annotationValues());
        String connect = String.join("\n",limits.methods().get(2).behaviorWithValues());
        if (limits.toString().toUpperCase().contains("HIDEME") || !connect.contains("equals(\"START\")") || !connect.contains("getHeader(\"token\")"))
            throw new AssertionError("Secrets are hidden and nothing else: " + limits);
        System.out.println("Source facts smoke tests passed.");
    }
}
