package com.danemadsen.maid.download;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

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
        // Minimal little-endian v3 header with zero tensors and metadata entries.
        byte[] valid = Arrays.copyOf("GGUF".getBytes(StandardCharsets.US_ASCII), 24);
        valid[4] = 3;
        ByteArrayInputStream split = new ByteArrayInputStream(valid) {
            @Override public int read(byte[] out, int start, int count) {
                return super.read(out, start, Math.min(1, count));
            }
        };
        GgufImportGuard.requireHeader(split);
        if (split.available() != valid.length - 4) throw new AssertionError("Read past header");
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
            GgufImportGuard.requireFile(file.toFile(), valid.length, "Unexpected size");
            refuses("Unexpected size", () ->
                    GgufImportGuard.requireFile(file.toFile(), valid.length + 1, "Unexpected size"));

            byte[] candidate = valid.clone();
            ByteBuffer version = ByteBuffer.wrap(candidate).order(ByteOrder.LITTLE_ENDIAN);
            version.putInt(4, 2);
            Files.write(file, candidate);
            GgufImportGuard.requireFile(file.toFile(), candidate.length, "Unexpected size");

            // Include byte-swapped v2/v3 and an unknown version with a valid low byte.
            for (int unsupported : new int[] {0, 1, 4, 0x02000000, 0x03000000, 0x103}) {
                version.putInt(4, unsupported);
                Files.write(file, candidate);
                refuses("Unexpected size", () ->
                        GgufImportGuard.requireFile(file.toFile(), candidate.length + 1, "Unexpected size"));
                refuses("Unsupported GGUF version", () ->
                        GgufImportGuard.requireFile(file.toFile(), candidate.length, "Unexpected size"));
                if (!Arrays.equals(candidate, Files.readAllBytes(file))) throw new AssertionError("File was modified");
            }

            for (int length : new int[] {4, 8, 23}) {
                byte[] truncated = Arrays.copyOf(valid, length);
                Files.write(file, truncated);
                refuses("Unexpected size", () ->
                        GgufImportGuard.requireFile(file.toFile(), valid.length, "Unexpected size"));
                refuses("Incomplete GGUF header", () ->
                        GgufImportGuard.requireFile(file.toFile(), length, "Unexpected size"));
                if (!Arrays.equals(truncated, Files.readAllBytes(file))) throw new AssertionError("File was modified");
            }

            for (int length : new int[] {8, valid.length}) {
                byte[] invalid = Arrays.copyOf("ZIP!data".getBytes(StandardCharsets.US_ASCII), length);
                Files.write(file, invalid);
                refuses("Invalid GGUF header", () ->
                        GgufImportGuard.requireFile(file.toFile(), length, "Unexpected size"));
                if (!Arrays.equals(invalid, Files.readAllBytes(file))) throw new AssertionError("File was modified");
            }
        } finally {
            Files.deleteIfExists(file);
        }
        System.out.println("PASS: model import guard checks length and GGUF header without modifying files");
    }
}
