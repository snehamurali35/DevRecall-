package com.devrecall.detector;

import com.devrecall.facts.SourceFactsExtractor;
import com.devrecall.model.Detection;
import com.devrecall.model.MethodFacts;
import com.github.javaparser.ast.CompilationUnit;
import java.nio.file.Path;
import java.util.*;

/** Candidate discovery, not a guarantee that these method calls are database writes. */
public final class MultiplePersistenceCallsDetector implements PatternDetector {
    private static final Set<String> WRITE_NAMES = Set.of(
        "save", "saveAll", "saveAndFlush", "insert", "update", "delete", "deleteById", "deleteAll"
    );

    @Override
    public List<Detection> detect(CompilationUnit cu, Path filePath) {
        List<Detection> detections = new ArrayList<>();
        for (MethodFacts method : new SourceFactsExtractor().extract(cu, filePath).methods()) {
            List<String> writes = method.calls().stream().filter(this::looksLikeWrite).toList();
            if (writes.size() < 2) continue;
            Map<String, Object> evidence = new LinkedHashMap<>();
            evidence.put("candidatePersistenceCalls", writes);
            evidence.put("annotations", method.annotations());
            evidence.put("unresolvedAnnotations", method.unresolvedAnnotations());
            evidence.put("methodSymbol", method.symbol());
            detections.add(new Detection(
                "MULTIPLE_PERSISTENCE_CALLS", "data-integrity", filePath.toString(),
                method.className(), method.methodName(), method.symbol(), method.lineNumber(), evidence
            ));
        }
        return detections;
    }

    private boolean looksLikeWrite(String call) {
        int dot = call.lastIndexOf('.');
        if (dot < 0 || !WRITE_NAMES.contains(call.substring(dot + 1))) return false;
        String receiver = call.substring(0, dot).toLowerCase(Locale.ROOT);
        return receiver.endsWith("repository") || receiver.endsWith("repo") || receiver.endsWith("dao");
    }
}
