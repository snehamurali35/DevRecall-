package com.devrecall.model;

import java.util.List;

public record SourceFacts(String filePath, List<MethodFacts> methods, List<MethodLinks> methodLinks,
                          String contentFingerprint, List<ValueConstant> constants,
                          /** The file as written, with comments. What looks like a secret is hidden. */ String code) {
    public SourceFacts(String filePath, List<MethodFacts> methods) {
        this(filePath,methods,List.of(),null,List.of(),"");
    }
}
