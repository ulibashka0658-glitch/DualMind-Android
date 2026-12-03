import { fetch as expoFetch } from "expo/fetch";
import { readBoundedResponseStream } from "./bounded-response-stream";

type Phase = "before-headers" | "after-chunk";

async function probe(phase: Phase) {
  const controller = new AbortController();
  let firstChunk = false;
  try {
    await readBoundedResponseStream((signal) =>
      (expoFetch as typeof fetch)("http://127.0.0.1:18765/" + phase, {
        method: "POST",
        headers: { Accept: "text/event-stream" },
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
  if (!__DEV__) throw new Error("Development-only diagnostic");
  return { client: [await probe("before-headers"), await probe("after-chunk")],
    nativeClose: "check-loopback-server" };
}
