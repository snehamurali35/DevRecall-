package com.devrecall.model;

/** A lexical candidate for a declared type/property, not proven aliasing or database identity. */
public record DataAccess(String key, String mode, String kind, String context, String contextWithValues) {}
