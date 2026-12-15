package com.devrecall.detector;

import com.devrecall.model.Detection;
import com.github.javaparser.ast.CompilationUnit;

import java.nio.file.Path;
import java.util.List;

public interface PatternDetector {

    List<Detection> detect(
        CompilationUnit cu,
        Path filePath
    );
}