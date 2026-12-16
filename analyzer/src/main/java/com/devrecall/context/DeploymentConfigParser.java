package com.devrecall.context;

import com.devrecall.model.DeploymentContext;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.dataformat.yaml.YAMLFactory;

import java.nio.file.Path;
import java.nio.file.Files;
import java.io.IOException;
import java.util.Optional;

public class DeploymentConfigParser {

    private final ObjectMapper mapper =
        new ObjectMapper(new YAMLFactory());

    public Optional<DeploymentContext> parse(Path filePath)
            throws IOException {

        if (!Files.exists(filePath)) {
            return Optional.empty();
        }

        JsonNode root = mapper.readTree(filePath.toFile());

        if (root == null ||
            !"Deployment".equals(root.path("kind").asText())) {
            return Optional.empty();
        }

        String deploymentName = root.path("metadata")
                                    .path("name")
                                    .asText(null);

        JsonNode replicasNode = root.path("spec")
                                    .path("replicas");

        Integer replicas = null;

        if (replicasNode.isIntegralNumber()
                && replicasNode.canConvertToInt()
                && replicasNode.asInt() >= 0) {
            replicas = replicasNode.asInt();
        }

        return Optional.of(new DeploymentContext(
            deploymentName,
            replicas,
            filePath.toString()
        ));
    }
}