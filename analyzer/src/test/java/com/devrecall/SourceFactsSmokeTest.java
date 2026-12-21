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
        if (redacted.semanticShape().stream().anyMatch(f -> f.contains("PRIVATE_LITERAL"))) {
            throw new AssertionError("Literal exposed in semantic facts");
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
        System.out.println("Source facts smoke tests passed.");
    }
}
