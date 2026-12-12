import { prepareBoundChatGptPlanAttempt } from "../../context/language-model/chatgpt-oauth-bound-attempt";
import { createChatGptPlanCatalogSession } from "../../context/language-model/chatgpt-plan-catalog-session";

function assertFixture(valid: unknown): asserts valid {
  if (!valid) throw new Error("Offline bound OAuth cancellation fixture mismatch");
}

/** Verify cancellation with memory-only adapters; no listener, browser or network is opened. */
export async function checkLocalBoundOAuthCancellation(outer: AbortSignal) {
  assertFixture(!outer.aborted);
  const owner = new AbortController();
  const consent = new AbortController();
  const abort = () => owner.abort();
  outer.addEventListener("abort", abort, { once: true });
  const session = createChatGptPlanCatalogSession();
  let calls = 0, closed = 0, discarded = 0, released = 0, verified = 0;
  let requestSignal: AbortSignal | null | undefined;
  let resolveRead!: (value: { done: boolean; value?: Uint8Array }) => void;
  const heldRead = new Promise<{ done: boolean; value?: Uint8Array }>(resolve => { resolveRead = resolve; });
  try {
    const attempt = await prepareBoundChatGptPlanAttempt({
      listener: { address: "127.0.0.1", port: 43210, close: () => { closed++; } },
      client: { kind: "register" },
      hostId: "urn:uuid:12345678-1234-4222-8333-123456789abc",
      signal: owner.signal,
      crypto: { random32: () => new Uint8Array(32).fill(++calls),
        sha256: async () => new Uint8Array(32).fill(7) },
      now: () => 10_000,
    });
    const query = new URL(attempt.authorizationUrl).searchParams;
    const callback = query.get("redirect_uri") + "?" + new URLSearchParams({
      state: query.get("state") ?? "", code: "synthetic-cancel-code", client_id: "fixture-cancel-client",
    });
    let outcome = "";
    try {
      outcome = await session.finishSignIn(attempt, callback, { approved: true, signal: consent.signal }, {
        nowSeconds: () => 100,
        async request(url, init) {
          assertFixture(closed === 1 && url === "https://auth.openai.com/api/accounts/oauth/token" &&
            init.method === "POST" && init.credentials === "omit" && !init.signal?.aborted);
          requestSignal = init.signal;
          return {
            url, ok: true, redirected: false,
            headers: { get: (name: string) => name.toLowerCase() === "content-type" ? "application/json" : null },
            body: { getReader: () => ({
              read() { owner.abort(); return heldRead; },
              cancel() { discarded++; return new Promise(() => {}); },
              releaseLock() { released++; },
            }) },
          } as unknown as Response;
        },
        async verifySignature() { verified++; throw new Error("Unexpected verification"); },
      }, undefined, { capturePlanAccess: true });
    } catch (error) {
      outcome = error instanceof Error ? error.message : "";
    }
    assertFixture(outcome === "ChatGPT code exchange could not be verified" && owner.signal.aborted &&
      !outer.aborted && !consent.signal.aborted && requestSignal?.aborted && closed === 1 &&
      discarded === 1 && released === 1 && verified === 0);
    resolveRead({ done: false, value: new TextEncoder().encode("{}") });
    let catalogOpened = false;
    const catalogRefused = await session.loadAuthorizedCatalog(async () => {
      catalogOpened = true;
      throw new Error("Unexpected catalog request");
    }).then(() => false, () => true);
    assertFixture(catalogRefused && !catalogOpened);
  } finally {
    outer.removeEventListener("abort", abort);
    owner.abort();
    consent.abort();
    session.revoke();
    resolveRead({ done: true });
  }
}
