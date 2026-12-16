package com.devrecall.model;

import java.util.List;

public record DecisionMemory(
    int schemaVersion,
    List<Decision> decisions
) {}