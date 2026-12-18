package com.devrecall.model;

import java.util.List;

public record SourceFacts(String filePath, List<MethodFacts> methods) {}
