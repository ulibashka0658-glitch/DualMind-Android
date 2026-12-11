import { readBoundedResponseStream, type BoundedStreamResponse } from "./bounded-response-stream";
import { requireChatGptPlanTextRuntime } from "./chatgpt-plan-text-runtime";

const URL = "https://auth.openai.com/.well-known/jwks.json";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MAX_TOKEN = 16 * 1024;
const MAX_JWKS = 64 * 1024;
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
type RecordValue = Record<string, unknown>;
type RsaVerify = (input: {
  modulus: Uint8Array;
  exponent: Uint8Array;
  data: Uint8Array;
  signature: Uint8Array;
}, signal?: AbortSignal) => Promise<boolean>;
type Adapters = {
  request: (url: string, init: RequestInit) =>
    Promise<BoundedStreamResponse & Pick<Response, "url" | "redirected">>;
} & (
  | { subtle: Pick<SubtleCrypto, "importKey" | "verify">; verifyRs256?: never }
  | { verifyRs256: RsaVerify; subtle?: never }
);

function object(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
  return value as RecordValue;
}

// Canonical base64url without padding. Crypto operations are delegated to the runtime.
function decode(value: unknown) {
  if (typeof value !== "string" || !value || value.length % 4 === 1 ||
      /[^A-Za-z0-9_-]/u.test(value)) throw new Error();
  const output = new Uint8Array(Math.floor(value.length * 6 / 8));
  let residue = 0, bits = 0, at = 0;
  for (const char of value) {
    residue = (residue << 6) | BASE64URL.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[at++] = residue >> bits;
      residue &= (1 << bits) - 1;
    }
  }
  if (residue !== 0) throw new Error();
  return output;
}

const jsonObject = (bytes: Uint8Array) =>
  object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown);

function selectKey(jwks: RecordValue, kid: string) {
  if (!Array.isArray(jwks.keys) || jwks.keys.length > 32) throw new Error();
  const matching = jwks.keys.map(object).filter(key => key.kid === kid);
  if (matching.length !== 1) throw new Error();
  const key = matching[0];
  if (key.kty !== "RSA" || (key.alg !== undefined && key.alg !== "RS256") ||
      (key.use !== undefined && key.use !== "sig") ||
      (key.key_ops !== undefined && (!Array.isArray(key.key_ops) ||
        key.key_ops.length !== 1 || key.key_ops[0] !== "verify")) ||
      key.d !== undefined || typeof key.n !== "string" || key.n.length > 683 ||
      typeof key.e !== "string" || key.e.length > 6) throw new Error();
  const n = decode(key.n), e = decode(key.e);
  if (n.length < 256 || n.length > 512 || n[0] === 0 || (n.length === 256 && n[0] < 128) ||
      e[0] === 0 || !(e[e.length - 1] & 1) || (e.length === 1 && e[0] === 1)) throw new Error();
  return { jwk: { kty: "RSA", n: key.n, e: key.e }, modulus: n, exponent: e };
}

/**
 * Verify the signature before exposing JWT claims. Nonce, issuer, account,
 * audience and expiry checks still belong to the OAuth identity validator.
 * No global fetch, credentials, redirects, cache, or token-supplied key locations.
 */
export function createChatGptIdSignatureVerifier(adapters: Adapters) {
  return async (token: string, signal?: AbortSignal): Promise<RecordValue> => {
    try {
      if (signal?.aborted || typeof token !== "string" || token.length > MAX_TOKEN) throw new Error();
      const nativeVerify = adapters.verifyRs256;
      const subtle = adapters.subtle;
      if (typeof nativeVerify !== "function" &&
          (typeof subtle?.importKey !== "function" || typeof subtle.verify !== "function")) throw new Error();
      requireChatGptPlanTextRuntime();
      const parts = token.split(".");
      if (parts.length !== 3 || parts[0].length > 1024) throw new Error();
      const [encodedHeader, encodedPayload, encodedSignature] = parts;
      const header = jsonObject(decode(encodedHeader));
      if (Object.keys(header).some(k => k !== "alg" && k !== "kid" && k !== "typ") ||
          header.alg !== "RS256" || (header.typ !== undefined && header.typ !== "JWT") ||
          typeof header.kid !== "string" || !header.kid || header.kid.length > 128 ||
          /[^!-~]/u.test(header.kid)) throw new Error();
      const payload = decode(encodedPayload), signature = decode(encodedSignature);
      if (signature.length < 256 || signature.length > 512) throw new Error();
      const bytes = await readBoundedResponseStream(async requestSignal => {
        const response = await adapters.request(URL, {
          method: "GET", headers: { Accept: "application/json" }, signal: requestSignal,
          credentials: "omit", redirect: "error", cache: "no-store",
        });
        if (response.url !== URL || response.redirected !== false) {
          try { if (response.body) void response.body.cancel().catch(() => undefined); } catch { /* ignore */ }
          throw new Error();
        }
        return response;
      }, { timeoutMs: 5000, wireLimit: MAX_JWKS, signal, expectedContentType: "application/json" });
      if (signal?.aborted) throw new Error();
      const { jwk, modulus, exponent } = selectKey(jsonObject(bytes), header.kid);
      if (modulus.length !== signature.length) throw new Error();
      const data = new TextEncoder().encode(encodedHeader + "." + encodedPayload);
      let valid: boolean;
      if (nativeVerify) {
        valid = await nativeVerify({ modulus, exponent, signature, data }, signal);
      } else {
        if (!subtle) throw new Error();
        const key = await subtle.importKey("jwk", jwk, ALGORITHM, false, ["verify"]);
        if (signal?.aborted) throw new Error();
        valid = await subtle.verify(ALGORITHM.name, key, signature, data);
      }
      if (valid !== true || signal?.aborted) throw new Error();
      return jsonObject(payload);
    } catch {
      throw new Error(signal?.aborted ? "ChatGPT identity check cancelled" : "ChatGPT identity signature could not be verified");
    }
  };
}
