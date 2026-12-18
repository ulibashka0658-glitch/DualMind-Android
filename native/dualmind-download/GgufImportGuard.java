package com.danemadsen.maid.download;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;

/** Checks the import format marker and byte count, not the integrity of the whole model. */
final class GgufImportGuard {
    private static final byte[] MAGIC = { 'G', 'G', 'U', 'F' };
    // GGUF v2/v3: magic, version, tensor count and metadata count.
    private static final int FIXED_HEADER_BYTES = MAGIC.length + Integer.BYTES + 2 * Long.BYTES;

    private GgufImportGuard() {}

    static void requireHeader(InputStream input) throws IOException {
        byte[] header = new byte[MAGIC.length];
        int offset = 0;
        while (offset < header.length) {
            int count = input.read(header, offset, header.length - offset);
            if (count <= 0) throw new IllegalStateException("Incomplete GGUF header");
            offset += count;
        }
        if (!Arrays.equals(header, MAGIC)) throw new IllegalStateException("Invalid GGUF header");
    }

    static void requireFile(File file, long expectedBytes, String sizeError) throws IOException {
        if (!file.isFile() || file.length() != expectedBytes) throw new IllegalStateException(sizeError);
        try (InputStream input = new FileInputStream(file)) {
            requireHeader(input);
            if (expectedBytes < FIXED_HEADER_BYTES) throw new IllegalStateException("Incomplete GGUF header");
        }
    }
}
