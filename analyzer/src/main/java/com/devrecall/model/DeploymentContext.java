package com.devrecall.model;

public record DeploymentContext(
    String deploymentName,
    Integer configuredReplicas,
    String sourceFile
) {}