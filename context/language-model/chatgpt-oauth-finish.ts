import type { createChatGptOAuthAttempt } from "./chatgpt-oauth-attempt";
import { prepareChatGptCodeExchange } from "./chatgpt-oauth-exchange-request";
import { exchangeAndStoreChatGptIdentity } from "./chatgpt-oauth-identity";

const MAX_TOKEN_BYTES = 64 * 1024;
const EXCHANGE_TIMEOUT_MS = 30_000;
type IdentityDependencies = Parameters<typeof exchangeAndStoreChatGptIdentity>[1];
type PlanAccess = Readonly<{
  scopes: readonly string[];
  expiresAtSeconds: number;
  accessToken: string;
}>;
type SignatureVerifier =
  | { verifySignature: IdentityDependencies["verifySignature"]; verifySignatureForAttempt?: never }
  | { verifySignature?: never; verifySignatureForAttempt: (token: string, signal: AbortSignal) => Promise<unknown> };
type Dependencies = Omit<IdentityDependencies, "exchange" | "saveIdentity" | "verifySignature"> & SignatureVerifier & {
  request: (url: string, init: RequestInit) => Promise<Response>;
  // Synchronous publication only. An async store must stage and guard its own commit.
  capturePlanAccess?: boolean;
  commitIdentity: (identity: Parameters<IdentityDependencies["saveIdentity"]>[0], access?: PlanAccess) => undefined;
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

function discardBody(body: { cancel(): Promise<void> } | null) {
  try {
    if (body) void body.cancel().catch(() => undefined);
  } catch {
    // Cleanup must not surface native adapter details.
  }
}

async function parseTokenResponse(
  response: Response, signal: AbortSignal, grant?: { expectedUrl: string; startedAt: number },
): Promise<{ idToken: string; access?: PlanAccess }> {
  if (!response.ok || response.redirected || (grant && response.url !== grant.expectedUrl) ||
      response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json" ||
      !response.body || signal.aborted) {
    discardBody(response.body);
    throw new Error("ChatGPT code exchange did not return usable JSON");
  }
  const reader = response.body.getReader();
  let body = "";
  let size = 0;
  let finished = false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (;;) {
      // Stop awaiting a reader even if its native cancel does not settle it.
      const part = await awaitAbortable(signal, () => reader.read());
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
    if (!grant) return { idToken: fields.id_token };
    const { access_token: accessToken, expires_in: duration, token_type: kind } = fields;
    if (typeof kind !== "string" || kind.toLowerCase() !== "bearer" ||
        typeof accessToken !== "string" || accessToken.length > 8192 ||
        !/^[A-Za-z0-9._~+/-]+=*$/.test(accessToken) || /[\s\u0000-\u001f\u007f]/u.test(accessToken) ||
        typeof duration !== "number" || !Number.isSafeInteger(duration) || duration <= 0 ||
        !Number.isSafeInteger(grant.startedAt) || grant.startedAt < 0 ||
        !Number.isSafeInteger(grant.startedAt + duration)) {
      throw new Error("Invalid ChatGPT plan access grant");
    }
    return {
      idToken: fields.id_token,
      access: Object.freeze({
        accessToken,
        expiresAtSeconds: grant.startedAt + duration,
        scopes: Object.freeze(scopes),
      }),
    };
  } catch {
    // Do not surface response bodies, credentials, or remote errors.
    throw new Error("ChatGPT code exchange could not be verified");
  } finally {
    if (!finished) discardBody(reader);
    try { reader.releaseLock(); } catch { /* Do not mask the exchange result. */ }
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
  checkActive(callerSignal);
  const { callback, isCurrent, abortSignals } = attempt.completeForExchange(callbackUrl);
  if (callback.kind === "denied") return "denied";
  const sources = new Set([callerSignal, ...abortSignals]);
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  for (const source of sources) {
    if (source.aborted) abort();
    else source.addEventListener("abort", abort, { once: true });
  }
  const cutoff = performance.now() + EXCHANGE_TIMEOUT_MS;
  const timeout = setTimeout(abort, EXCHANGE_TIMEOUT_MS);
  const active = () => {
    if (!isCurrent() || performance.now() >= cutoff) abort();
    checkActive(signal);
  };
  let access: PlanAccess | undefined;
  try {
    await exchangeAndStoreChatGptIdentity(callback, {
      nowSeconds: deps.nowSeconds,
      async exchange(input) {
        active();
        const { url, init } = prepareChatGptCodeExchange(input, signal);
        const grant = deps.capturePlanAccess === true
          ? { expectedUrl: url, startedAt: Math.floor(deps.nowSeconds()) } : undefined;
        if (grant) {
          init.credentials = "omit";
          init.cache = "no-store";
        }
        let response: Response;
        try {
          response = await awaitAbortable(signal, () => deps.request(url, init),
            late => discardBody(late.body));
        } catch {
          active();
          throw new Error("ChatGPT code exchange unavailable");
        }
        const parsed = await parseTokenResponse(response, signal, grant);
        access = parsed.access;
        return { idToken: parsed.idToken };
      },
      async verifySignature(token) {
        active();
        try {
          return await awaitAbortable(signal, () => deps.verifySignatureForAttempt
            ? deps.verifySignatureForAttempt(token, signal)
            : deps.verifySignature(token));
        } catch {
          active();
          throw new Error("ChatGPT identity signature could not be verified");
        }
      },
      async saveIdentity(identity) {
        if (access) {
          const now = deps.nowSeconds();
          if (!Number.isFinite(now) || now < 0 || access.expiresAtSeconds <= now) {
            throw new Error("ChatGPT plan access grant expired");
          }
        }
        active();
        // No await between the abort check and synchronous publication.
        if (access) deps.commitIdentity(identity, access);
        else deps.commitIdentity(identity);
      },
    }, savedSubject);
    return "verified";
  } finally {
    clearTimeout(timeout);
    for (const source of sources) source.removeEventListener("abort", abort);
  }
}
