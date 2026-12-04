import { applicationId } from "expo-application";
import { isExpoLoopbackDiagnosticEnabled } from "./expo-loopback-availability";
import { randomUUID } from "expo-crypto";
import { fetch as expoFetch } from "expo/fetch";
import { readBoundedResponseStream } from "./bounded-response-stream";

type Phase = "before-headers" | "after-chunk";

async function probe(phase: Phase, session: string) {
  const controller = new AbortController();
  let firstChunk = false;
  try {
    await readBoundedResponseStream((signal) =>
      (expoFetch as typeof fetch)("http://127.0.0.1:18765/" + phase, {
        method: "POST",
        headers: { Accept: "text/event-stream", "X-DualMind-Probe": session },
        redirect: "error",
        signal,
      }), {
      timeoutMs: phase === "before-headers" ? 1500 : 4000,
      wireLimit: 1024,
      signal: controller.signal,
      onAcceptedChunk() {
        firstChunk = true;
        if (phase === "after-chunk") controller.abort();
      },
    });
    return { phase, firstChunk, result: "unexpected-eof" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const result = message === "request cancelled" ? "cancelled"
      : message === "request deadline exceeded" ? "deadline" : "transport-error";
    return { phase, firstChunk, result };
  }
}

export async function runExpoLoopbackDiagnostic() {
  if (!isExpoLoopbackDiagnosticEnabled(__DEV__, applicationId)) {
    throw new Error("Diagnostic is available only in development and QA builds");
  }
  const session = randomUUID();
  return { session, client: [await probe("before-headers", session), await probe("after-chunk", session)],
    nativeClose: "check-loopback-server" };
}
