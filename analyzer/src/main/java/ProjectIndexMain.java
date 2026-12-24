package com.devrecall;

import com.devrecall.facts.SourceFactsExtractor;
import com.devrecall.model.SourceFacts;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.github.javaparser.StaticJavaParser;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

/** Bounded local source inventory. No application execution, no remote calls. */
public final class ProjectIndexMain {
    private static final int MAX_FILES = 200;
    private static final long MAX_BYTES = 200_000;
    private static final Set<String> EXCLUDED = Set.of("target","build",".git","node_modules",".gradle","dist");
    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]).toAbsolutePath().normalize();
        List<SourceFacts> sources = new ArrayList<>();
        int skipped = 0;
        boolean truncated = false;
        List<Path> files = new ArrayList<>();
        Files.walkFileTree(root, new SimpleFileVisitor<Path>() {
            @Override public FileVisitResult preVisitDirectory(Path dir, java.nio.file.attribute.BasicFileAttributes attrs) {
                return !dir.equals(root) && EXCLUDED.contains(dir.getFileName().toString())
                    ? FileVisitResult.SKIP_SUBTREE : FileVisitResult.CONTINUE;
            }
            @Override public FileVisitResult visitFile(Path file, java.nio.file.attribute.BasicFileAttributes attrs) {
                if (attrs.isRegularFile() && file.toString().endsWith(".java")) files.add(file);
                return files.size() > MAX_FILES ? FileVisitResult.TERMINATE : FileVisitResult.CONTINUE;
            }
            @Override public FileVisitResult visitFileFailed(Path file, java.io.IOException failure) throws java.io.IOException {
                throw failure;
            }
        });
        truncated = files.size() > MAX_FILES;
        files.sort(Comparator.comparing(Path::toString));
        for (Path file : files.stream().limit(MAX_FILES).toList()) {
            try {
                if (Files.size(file) > MAX_BYTES) { skipped++; continue; }
                byte[] data = Files.readAllBytes(file);
                if (data.length > MAX_BYTES) { skipped++; continue; }
                SourceFacts facts = new SourceFactsExtractor().extract(
                    StaticJavaParser.parse(new String(data,StandardCharsets.UTF_8)),file);
                String fingerprint = "sha256:" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
                sources.add(new SourceFacts(facts.filePath(),facts.methods(),facts.methodLinks(),fingerprint,facts.constants(),facts.code()));
            } catch (Exception error) {
                skipped++;
            }
        }
        System.out.println(new ObjectMapper().writeValueAsString(Map.of("sources",sources,"skipped",skipped,"truncated",truncated)));
    }
}
