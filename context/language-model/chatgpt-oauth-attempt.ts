// In-memory initial registration only. No browser, network, tokens, or persistence.
type Crypto = {
  random32: () => Uint8Array;
  sha256: (value: string) => Promise<Uint8Array>;
};
type BeginResult = { redirectUri: string; state: string; nonce: string; challenge: string };
type CallbackResult =
  | { kind: "code"; code: string; clientId: string; verifier: string; nonce: string; redirectUri: string }
  | { kind: "denied" };
type Attempt = BeginResult & { verifier: string; expiresAt: number };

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
  const cancel = () => {
    generation++;
    starting = false;
    pending = undefined;
  };
  const expire = () => {
    if (pending && now() >= pending.expiresAt) cancel();
  };
  return {
    async begin(port: number): Promise<BeginResult> {
      expire();
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid callback port");
      if (starting || pending) throw new Error("An OAuth attempt is already active");
      starting = true;
      const started = ++generation;
      const expiresAt = now() + MAX_AGE_MS;
      try {
        const redirectUri = "http://127.0.0.1:" + port + "/auth/callback";
        const state = encode256(crypto.random32());
        const nonce = encode256(crypto.random32());
        const verifier = encode256(crypto.random32());
        const challenge = encode256(await crypto.sha256(verifier));
        if (generation !== started || now() >= expiresAt) throw new Error("OAuth attempt no longer active");
        pending = { state, nonce, redirectUri, verifier, challenge, expiresAt };
        return { state, nonce, redirectUri, challenge };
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
      if (error || !code || code.length > 2048 || !/^[A-Za-z0-9_-]{1,160}$/.test(clientId)) {
        throw new Error("Invalid OAuth result");
      }
      cancel();
      return { kind: "code", code, clientId, verifier: attempt.verifier,
        nonce: attempt.nonce, redirectUri: attempt.redirectUri };
    },
    cancel,
  };
}
