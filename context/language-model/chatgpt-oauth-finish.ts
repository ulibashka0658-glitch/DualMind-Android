import type { CallbackResult } from "./chatgpt-oauth-attempt";
import { prepareChatGptCodeExchange } from "./chatgpt-oauth-exchange-request";
import { exchangeAndStoreChatGptIdentity } from "./chatgpt-oauth-identity";

const MAX_TOKEN_BYTES = 64 * 1024;
type IdentityDependencies = Parameters<typeof exchangeAndStoreChatGptIdentity>[1];
type Dependencies = Omit<IdentityDependencies, "exchange"> & {
  request: (url: string, init: RequestInit) => Promise<Response>;
};

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new Error("ChatGPT sign-in canceled");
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

/** In-test orchestration only. The caller must inject I/O and a bounded signal. */
export async function finishChatGptPlanIdentity(
  attempt: { complete(url: string): CallbackResult },
  callbackUrl: string,
  signal: AbortSignal,
  deps: Dependencies,
  savedSubject?: string,
): Promise<"verified" | "denied"> {
  const callback = attempt.complete(callbackUrl);
  if (callback.kind === "denied") return "denied";
  checkActive(signal);
  await exchangeAndStoreChatGptIdentity(callback, {
    nowSeconds: deps.nowSeconds,
    async exchange(input) {
      const { url, init } = prepareChatGptCodeExchange(input, signal);
      let response: Response;
      try { response = await deps.request(url, init); }
      catch { throw new Error("ChatGPT code exchange unavailable"); }
      return parseTokenResponse(response, signal);
    },
    verifySignature: token => {
      checkActive(signal);
      return deps.verifySignature(token);
    },
    saveIdentity: identity => {
      checkActive(signal);
      return deps.saveIdentity(identity);
    },
  }, savedSubject);
  return "verified";
}
