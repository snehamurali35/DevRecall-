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
        System.out.println("Source facts smoke tests passed.");
    }
}
