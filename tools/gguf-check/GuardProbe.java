package com.danemadsen.maid.download;

import java.io.File;
import java.io.IOException;

public final class GuardProbe {
    public static void main(String[] args) throws IOException {
        File fixture = new File(args[0]);
        try {
            GgufImportGuard.requireFile(fixture, fixture.length(), "Size mismatch");
            System.out.println("accepted");
        } catch (IllegalStateException expected) {
            System.out.println(expected.getMessage());
        }
    }
}
