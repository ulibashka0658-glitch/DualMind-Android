import type { createChatGptOAuthAttempt } from "./chatgpt-oauth-attempt";
import { prepareChatGptCodeExchange } from "./chatgpt-oauth-exchange-request";
import { exchangeAndStoreChatGptIdentity } from "./chatgpt-oauth-identity";

const MAX_TOKEN_BYTES = 64 * 1024;
const EXCHANGE_TIMEOUT_MS = 30_000;
type IdentityDependencies = Parameters<typeof exchangeAndStoreChatGptIdentity>[1];
type Dependencies = Omit<IdentityDependencies, "exchange" | "saveIdentity"> & {
  request: (url: string, init: RequestInit) => Promise<Response>;
  // Synchronous publication only. An async store must stage and guard its own commit.
  commitIdentity: (identity: Parameters<IdentityDependencies["saveIdentity"]>[0]) => undefined;
};

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new Error("ChatGPT sign-in canceled");
}

function awaitAbortable<T>(signal: AbortSignal, work: () => Promise<T>, discard?: (value: T) => void) {
  checkActive(signal);
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new Error("ChatGPT sign-in canceled"));
    signal.addEventListener("abort", cancel, { once: true });
    Promise.resolve().then(() => {
      checkActive(signal);
      return work();
    }).then(value => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) {
        try { discard?.(value); } catch { /* Do not surface transport cleanup errors. */ }
        cancel();
      } else {
        resolve(value);
      }
    }, err => {
      signal.removeEventListener("abort", cancel);
      reject(err);
    });
  });
}

async function parseTokenResponse(response: Response, signal: AbortSignal): Promise<{ idToken: string }> {
  if (!response.ok || response.redirected ||
      response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json" ||
      !response.body || signal.aborted) {
    if (response.body) void response.body.cancel().catch(() => undefined);
    throw new Error("ChatGPT code exchange did not return usable JSON");
  }
  const reader = response.body.getReader();
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", onAbort, { once: true });
  let body = "";
  let size = 0;
  let finished = false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (;;) {
      checkActive(signal);
      const part = await reader.read();
      checkActive(signal);
      if (part.done) { finished = true; break; }
      size += part.value.byteLength;
      if (size > MAX_TOKEN_BYTES) throw new Error("ChatGPT code exchange response too large");
      body += decoder.decode(part.value, { stream: true });
    }
    const value: unknown = JSON.parse(body + decoder.decode());
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Invalid ChatGPT code exchange response");
    }
    const fields = value as Record<string, unknown>;
    const scopes = typeof fields.scope === "string" ? fields.scope.split(/\s+/) : [];
    if (!scopes.includes("chatgpt.tokens.use.direct") || !scopes.includes("resource.invoke") ||
        typeof fields.id_token !== "string") {
      throw new Error("ChatGPT plan permission or identity missing");
    }
    return { idToken: fields.id_token };
  } catch {
    // Do not surface response bodies, credentials, or remote errors.
    throw new Error("ChatGPT code exchange could not be verified");
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (!finished) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** In-test orchestration only. The caller must inject I/O; no real client is provided. */
export async function finishChatGptPlanIdentity(
  attempt: Pick<ReturnType<typeof createChatGptOAuthAttempt>, "completeForExchange">,
  callbackUrl: string,
  callerSignal: AbortSignal,
  deps: Dependencies,
  savedSubject?: string,
): Promise<"verified" | "denied"> {
  const { callback, isCurrent } = attempt.completeForExchange(callbackUrl);
  if (callback.kind === "denied") return "denied";
  checkActive(callerSignal);
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  callerSignal.addEventListener("abort", abort, { once: true });
  const cutoff = performance.now() + EXCHANGE_TIMEOUT_MS;
  const timeout = setTimeout(abort, EXCHANGE_TIMEOUT_MS);
  const active = () => {
    if (!isCurrent() || performance.now() >= cutoff) abort();
    checkActive(signal);
  };
  try {
    await exchangeAndStoreChatGptIdentity(callback, {
      nowSeconds: deps.nowSeconds,
      async exchange(input) {
        active();
        const { url, init } = prepareChatGptCodeExchange(input, signal);
        let response: Response;
        try {
          response = await awaitAbortable(signal, () => deps.request(url, init),
            late => { if (late.body) void late.body.cancel().catch(() => undefined); });
        } catch {
          active();
          throw new Error("ChatGPT code exchange unavailable");
        }
        return parseTokenResponse(response, signal);
      },
      verifySignature: token => {
        active();
        return awaitAbortable(signal, () => deps.verifySignature(token));
      },
      async saveIdentity(identity) {
        active();
        // No await between the abort check and synchronous publication.
        deps.commitIdentity(identity);
      },
    }, savedSubject);
    return "verified";
  } finally {
    clearTimeout(timeout);
    callerSignal.removeEventListener("abort", abort);
  }
}
