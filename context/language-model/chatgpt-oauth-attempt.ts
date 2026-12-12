// In-memory OAuth attempts; caller supplies the registered client for reauthorization. No browser, network, tokens, or persistence.
type Crypto = {
  random32: () => Uint8Array;
  sha256: (value: string) => Promise<Uint8Array>;
};
type Client = { kind: "register" } | { kind: "reauthorize"; clientId: string };
type BeginResult = {
  redirectUri: string; state: string; nonce: string; challenge: string;
  authorizationClientId: string;
};
type ExchangeFields = { code: string; verifier: string; nonce: string; redirectUri: string };
export type CallbackResult =
  | (ExchangeFields & { kind: "registration-candidate"; candidateClientId: string })
  | (ExchangeFields & { kind: "code"; clientId: string })
  | { kind: "denied" };
type Attempt = BeginResult & { client: Client; verifier: string; expiresAt: number };

const DYNAMIC_CLIENT = "dynamic_agent_client";
const validIssuedId = (id: string) => /^[A-Za-z0-9_-]{1,160}$/.test(id) && id !== DYNAMIC_CLIENT;

const MAX_AGE_MS = 180_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encode256(bytes: Uint8Array): string {
  if (bytes.length !== 32) throw new Error("Expected 32 cryptographic bytes");
  let value = 0;
  let bits = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += ALPHABET[(value >> bits) & 63];
    }
  }
  if (bits) out += ALPHABET[(value << (6 - bits)) & 63];
  return out;
}

function equalState(given: string, expected: string) {
  let diff = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= (given.charCodeAt(i) || 0) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function createChatGptOAuthAttempt(crypto: Crypto, now: () => number) {
  let generation = 0;
  let starting = false;
  let pending: Attempt | undefined;
  let exchange: AbortController | undefined;
  const stopExchange = () => {
    const previous = exchange;
    exchange = undefined;
    previous?.abort();
  };
  const cancel = () => {
    generation++;
    starting = false;
    pending = undefined;
    stopExchange();
  };
  const expire = () => {
    if (pending && now() >= pending.expiresAt) cancel();
  };
  const manager = {
    async begin(port: number, config: Client): Promise<BeginResult> {
      expire();
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid callback port");
      if (starting || pending) throw new Error("An OAuth attempt is already active");
      // Snapshot the trusted configuration before awaiting crypto.
      let client: Client;
      if (config?.kind === "register") client = { kind: "register" };
      else if (config?.kind === "reauthorize" && typeof config.clientId === "string" &&
               validIssuedId(config.clientId)) client = { kind: "reauthorize", clientId: config.clientId };
      else throw new Error("Invalid OAuth client configuration");
      const authorizationClientId = client.kind === "register" ? DYNAMIC_CLIENT : client.clientId;
      starting = true;
      const started = ++generation;
      try {
        // Listeners of an invalidated exchange can synchronously reenter.
        stopExchange();
        if (generation !== started) throw new Error("OAuth attempt no longer active");
        const expiresAt = now() + MAX_AGE_MS;
        const redirectUri = "http://127.0.0.1:" + port + "/auth/callback";
        const state = encode256(crypto.random32());
        const nonce = encode256(crypto.random32());
        const verifier = encode256(crypto.random32());
        const challenge = encode256(await crypto.sha256(verifier));
        if (generation !== started || now() >= expiresAt) throw new Error("OAuth attempt no longer active");
        pending = { state, nonce, redirectUri, verifier, challenge, authorizationClientId, client, expiresAt };
        return { state, nonce, redirectUri, challenge, authorizationClientId };
      } finally {
        if (generation === started) starting = false;
      }
    },
    complete(rawUrl: string): CallbackResult {
      expire();
      const attempt = pending;
      if (!attempt) throw new Error("No active OAuth attempt");
      if (rawUrl.length > 4096 || !rawUrl.startsWith(attempt.redirectUri + "?")) {
        throw new Error("Unexpected OAuth callback");
      }
      const url = new URL(rawUrl);
      if (url.hash) throw new Error("Unexpected OAuth callback");
      const one = (key: string) => {
        const entries = url.searchParams.getAll(key);
        if (entries.length > 1) throw new Error("Duplicate OAuth callback parameter");
        return entries[0] ?? "";
      };
      if (!equalState(one("state"), attempt.state)) throw new Error("Invalid OAuth state");
      const error = one("error");
      const code = one("code");
      const clientId = one("client_id");
      if (error === "access_denied" && !code) {
        cancel();
        return { kind: "denied" };
      }
      if (error || !code || code.length > 2048) throw new Error("Invalid OAuth result");
      const fields = { code, verifier: attempt.verifier, nonce: attempt.nonce, redirectUri: attempt.redirectUri };
      if (attempt.client.kind === "reauthorize") {
        if (url.searchParams.has("client_id") && clientId !== attempt.client.clientId) {
          throw new Error("OAuth client does not match the active registration");
        }
        cancel();
        return { kind: "code", clientId: attempt.client.clientId, ...fields };
      }
      if (!validIssuedId(clientId)) throw new Error("Missing or invalid registered OAuth client");
      cancel();
      // This value is provisional until the token exchange and ID-token validation.
      return { kind: "registration-candidate", candidateClientId: clientId, ...fields };
    },
    cancel,
  };
  return {
    ...manager,
    completeForExchange(rawUrl: string) {
      const callback = manager.complete(rawUrl);
      const completedGeneration = generation;
      // Consuming the callback is one-use. A later begin or cancel invalidates
      // permission to publish the identity from this exchange.
      const abortSignals: AbortSignal[] = [];
      if (callback.kind !== "denied") {
        exchange = new AbortController();
        abortSignals.push(exchange.signal);
      }
      return { callback, abortSignals, isCurrent: () => generation === completedGeneration };
    },
  };
}
