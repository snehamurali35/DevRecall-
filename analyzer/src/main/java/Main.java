package com.devrecall;

import com.devrecall.engine.AnalysisEngine;
import com.devrecall.detector.InMemoryStateDetector;
import com.devrecall.model.Detection;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.file.Path;
import java.util.List;

public class Main {

    public static void main(String[] args) throws Exception {

        if (args.length == 0) {
            System.err.println("Provide a Java file path.");
            return;
        }

        AnalysisEngine engine = new AnalysisEngine(
            List.of(new InMemoryStateDetector())
        );

        List<Detection> results =
            engine.analyze(Path.of(args[0]));

        ObjectMapper mapper = new ObjectMapper();

        System.out.println(
            mapper.writerWithDefaultPrettyPrinter()
                .writeValueAsString(results)
        );
    }
}