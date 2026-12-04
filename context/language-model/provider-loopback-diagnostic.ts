import { applicationId } from "expo-application";
import { randomUUID } from "expo-crypto";
import { fetch as expoFetch } from "expo/fetch";
import OpenAI from "openai";
import { isExpoLoopbackDiagnosticEnabled } from "./expo-loopback-availability";
import { createOpenAIClient } from "./openai";

type Phase = "before-headers" | "after-chunk";

async function probe(phase: Phase, session: string) {
  const baseURL = `http://127.0.0.1:18766/${phase}/v1`;
  const client = createOpenAIClient(new OpenAI({
    apiKey: "dualmind-loopback",
    baseURL,
    defaultHeaders: { "X-DualMind-Probe": session },
    fetch: (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== baseURL + "/chat/completions") throw new Error("Non-fixture URL");
      return (expoFetch as typeof fetch)(input, { ...init, redirect: "error" });
    },
  }));
  const abort = new AbortController();
  let firstChunk = false;
  let trigger: "deadline" | "first-chunk" | undefined;
  const timer = setTimeout(() => {
    trigger = "deadline";
    abort.abort();
  }, phase === "before-headers" ? 1500 : 4000);
  try {
    await client.prompt({
      model: "fixture",
      messages: [{ id: "fixture", role: "user", root: "fixture", content: "fixture" }],
      parameters: {},
      imagesSupported: false,
      signal: abort.signal,
      shouldStop: () => abort.signal.aborted,
      onUpdate: text => {
        if (phase === "after-chunk" && text === "fixture") {
          firstChunk = true;
          trigger = "first-chunk";
          abort.abort();
        }
      },
    });
    return { phase, firstChunk, result: trigger ?? "unexpected-eof" };
  } catch {
    return { phase, firstChunk, result: trigger ?? "transport-error" };
  } finally {
    clearTimeout(timer);
  }
}

export async function runProviderLoopbackDiagnostic() {
  if (!isExpoLoopbackDiagnosticEnabled(__DEV__, applicationId)) {
    throw new Error("Diagnostic is available only in development and QA builds");
  }
  const session = randomUUID();
  return { session, client: [await probe("before-headers", session), await probe("after-chunk", session)],
    nativeClose: "check-loopback-server" };
}
