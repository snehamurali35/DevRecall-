package com.devrecall.engine;

import com.devrecall.detector.PatternDetector;
import com.devrecall.model.Detection;
import com.devrecall.parser.JavaSourceParser;
import com.github.javaparser.ast.CompilationUnit;

import java.nio.file.Path;
import java.io.IOException;
import java.util.*;

public class AnalysisEngine {

    private final JavaSourceParser parser;
    private final List<PatternDetector> detectors;

    public AnalysisEngine(List<PatternDetector> detectors) {
        this.parser = new JavaSourceParser();
        this.detectors = detectors;
    }

    public List<Detection> analyze(Path filePath)
            throws IOException {

        CompilationUnit cu = parser.parse(filePath);

        List<Detection> results = new ArrayList<>();

        for (PatternDetector detector : detectors) {
            results.addAll(detector.detect(cu, filePath));
        }

        return results;
    }
}