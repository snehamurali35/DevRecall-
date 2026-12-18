package com.devrecall.model;

import java.util.List;

public record AnalysisResult(
    List<Detection> detections,
    DeploymentContext deploymentContext,
    SourceFacts sourceFacts
) {}
