package com.devrecall.memory;

import com.devrecall.model.DecisionMemory;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.file.Path;
import java.nio.file.Files;
import java.io.IOException;
import java.util.List;

public class DecisionStore {

    private final ObjectMapper mapper =
        new ObjectMapper();

    public DecisionMemory load(Path projectRoot)
            throws IOException {

        Path decisionPath =
            projectRoot.resolve("decisions.json");

        if (!Files.exists(decisionPath)) {
            return new DecisionMemory(1, List.of());
        }

        return mapper.readValue(
            decisionPath.toFile(),
            DecisionMemory.class
        );
    }
}