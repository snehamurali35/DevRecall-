package com.devrecall.engine;

import com.devrecall.detector.PatternDetector;
import com.devrecall.facts.SourceFactsExtractor;
import com.devrecall.model.Detection;
import com.devrecall.model.DeploymentContext;
import com.devrecall.model.AnalysisResult;
import com.devrecall.parser.JavaSourceParser;
import com.devrecall.context.DeploymentConfigParser;
import com.github.javaparser.ast.CompilationUnit;

import java.nio.file.Path;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

public class AnalysisEngine {

    private final JavaSourceParser parser;
    private final DeploymentConfigParser deploymentParser;
    private final List<PatternDetector> detectors;

    public AnalysisEngine(List<PatternDetector> detectors) {
        this.parser = new JavaSourceParser();
        this.deploymentParser = new DeploymentConfigParser();
        this.detectors = detectors;
    }

    public AnalysisResult analyze(
            Path filePath, Path projectRoot) throws IOException {

        CompilationUnit cu = parser.parse(filePath);

        List<Detection> results = new ArrayList<>();

        for (PatternDetector detector : detectors) {
            results.addAll(detector.detect(cu, filePath));
        }

        Path deploymentPath =
            projectRoot.resolve("deployment.yaml");

        DeploymentContext deploymentContext =
            deploymentParser.parse(deploymentPath)
                            .orElse(null);

        return new AnalysisResult(
            results,
            deploymentContext,
            new SourceFactsExtractor().extract(cu, filePath)
        );
    }
}