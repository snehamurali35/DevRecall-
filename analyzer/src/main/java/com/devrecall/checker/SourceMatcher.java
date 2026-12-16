package com.devrecall.checker;

import com.devrecall.model.DecisionSource;
import com.devrecall.model.Detection;

import java.nio.file.Path;
import java.util.List;
import java.util.Objects;

public class SourceMatcher {

    public boolean matches(
            DecisionSource source,
            List<Detection> detections,
            Path projectRoot) {

        if (source == null
                || source.file() == null
                || source.symbol() == null
                || source.patternId() == null) {
            return false;
        }

        Path expectedPath = projectRoot
            .resolve(source.file())
            .toAbsolutePath()
            .normalize();

        for (Detection detection : detections) {

            Path actualPath = Path.of(detection.filePath())
                .toAbsolutePath()
                .normalize();

            boolean sameFile =
                expectedPath.equals(actualPath);

            boolean sameSymbol = Objects.equals(
                source.symbol(),
                detection.symbol()
            );

            boolean samePattern = Objects.equals(
                source.patternId(),
                detection.patternId()
            );

            if (sameFile && sameSymbol && samePattern) {
                return true;
            }
        }

        return false;
    }
}