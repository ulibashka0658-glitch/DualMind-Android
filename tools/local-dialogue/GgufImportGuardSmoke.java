package com.danemadsen.maid.download;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

public final class GgufImportGuardSmoke {
    @FunctionalInterface
    private interface CheckedRun { void run() throws IOException; }

    private static void refuses(String reason, CheckedRun check) throws IOException {
        try {
            check.run();
        } catch (IllegalStateException expected) {
            if (reason.equals(expected.getMessage())) return;
            throw new AssertionError("Unexpected refusal", expected);
        }
        throw new AssertionError("Invalid input accepted: " + reason);
    }

    public static void main(String[] args) throws IOException {
        byte[] valid = "GGUFdata".getBytes(StandardCharsets.US_ASCII);
        ByteArrayInputStream split = new ByteArrayInputStream(valid) {
            @Override public int read(byte[] out, int start, int count) {
                return super.read(out, start, Math.min(1, count));
            }
        };
        GgufImportGuard.requireHeader(split);
        if (split.available() != 4) throw new AssertionError("Read past header");
        refuses("Incomplete GGUF header", () ->
                GgufImportGuard.requireHeader(new ByteArrayInputStream(new byte[] { 'G', 'G', 'U' })));
        refuses("Incomplete GGUF header", () ->
                GgufImportGuard.requireHeader(new ByteArrayInputStream(valid) {
                    @Override public int read(byte[] out, int start, int count) { return 0; }
                }));

        if (args.length > 1 || (args.length == 1 && !"/data/local/tmp".equals(args[0]))) {
            throw new IllegalArgumentException("Expected JVM default or isolated ART scratch directory");
        }
        Path file = args.length == 1
                ? Files.createTempFile(java.nio.file.Paths.get(args[0]), "dualmind-gguf-guard", ".gguf")
                : Files.createTempFile("dualmind-gguf-guard", ".gguf");
        try {
            Files.write(file, valid);
            GgufImportGuard.requireFile(file.toFile(), 8, "Unexpected size");
            refuses("Unexpected size", () -> GgufImportGuard.requireFile(file.toFile(), 9, "Unexpected size"));
            Files.write(file, "ZIP!data".getBytes(StandardCharsets.US_ASCII));
            refuses("Invalid GGUF header", () -> GgufImportGuard.requireFile(file.toFile(), 8, "Unexpected size"));
            if (!new String(Files.readAllBytes(file), StandardCharsets.US_ASCII).equals("ZIP!data")) throw new AssertionError("File was modified");
        } finally {
            Files.deleteIfExists(file);
        }
        System.out.println("PASS: model import guard checks length and GGUF header without modifying files");
    }
}
