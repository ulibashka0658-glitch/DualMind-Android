import type { CallbackResult } from "./chatgpt-oauth-attempt";

type CompletedCallback = Exclude<CallbackResult, { kind: "denied" }>;
type Identity = { issuer: string; clientId: string; subject: string };
type ExchangeRequest = { code: string; verifier: string; redirectUri: string; clientId: string };
type Dependencies = {
  exchange: (request: ExchangeRequest) => Promise<{ idToken: string }>;
  // Must verify the signature against the pinned issuer's trusted keys (not just decode).
  verifySignature: (idToken: string) => Promise<unknown>;
  saveIdentity: (identity: Identity) => Promise<void>;
  nowSeconds: () => number;
};

const OPENAI_ISSUER = "https://auth.openai.com";

function validateIdentity(value: unknown, clientId: string, nonce: string, now: number): Identity {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid verified identity");
  }
  const claims = value as Record<string, unknown>;
  if (claims.iss !== OPENAI_ISSUER) throw new Error("Unexpected identity issuer");
  const audience = claims.aud;
  // This prototype supports only the single-client token shape.
  const audienceMatch = audience === clientId ||
    (Array.isArray(audience) && audience.length === 1 && audience[0] === clientId);
  if (!audienceMatch || (claims.azp !== undefined && claims.azp !== clientId)) {
    throw new Error("Unexpected identity audience");
  }
  if (claims.nonce !== nonce) throw new Error("Unexpected identity nonce");
  if (typeof claims.exp !== "number" || !Number.isSafeInteger(claims.exp) ||
      !Number.isFinite(now) || claims.exp <= now) throw new Error("Expired or invalid identity");
  if (typeof claims.sub !== "string" || !claims.sub.trim() || claims.sub.length > 255) {
    throw new Error("Invalid identity subject");
  }
  return { issuer: OPENAI_ISSUER, clientId, subject: claims.sub };
}

/** Contract tested with injected adapters. This module does not perform I/O itself. */
export async function exchangeAndStoreChatGptIdentity(
  callback: CompletedCallback,
  deps: Dependencies,
  savedSubject?: string,
): Promise<void> {
  const reauthorizing = callback.kind === "code";
  if (reauthorizing && (typeof savedSubject !== "string" || !savedSubject.trim())) {
    throw new Error("Saved account required for reauthorization");
  }
  const clientId = callback.kind === "registration-candidate" ? callback.candidateClientId : callback.clientId;
  const { code, verifier, redirectUri, nonce } = callback;
  const { idToken } = await deps.exchange({ code, verifier, redirectUri, clientId });
  if (typeof idToken !== "string" || !idToken || idToken.length > 16384) {
    throw new Error("Missing or invalid identity token");
  }
  const claims = await deps.verifySignature(idToken);
  const identity = validateIdentity(claims, clientId, nonce, deps.nowSeconds());
  if (reauthorizing && identity.subject !== savedSubject) throw new Error("Unexpected account");
  await deps.saveIdentity(identity);
}
