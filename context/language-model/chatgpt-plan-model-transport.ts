import type { createChatGptPlanCatalogSession } from "./chatgpt-plan-catalog-session";
import type { BoundedStreamResponse } from "./bounded-response-stream";

type OpenCatalog = Parameters<ReturnType<typeof createChatGptPlanCatalogSession>["loadCatalog"]>[0];
type Identity = Parameters<OpenCatalog>[0];
type Credential = Readonly<{
  identity: Identity;
  scopes: readonly string[];
  expiresAtSeconds: number;
  accessToken: string;
}>;
type CatalogResponse = BoundedStreamResponse & Pick<Response, "url" | "redirected">;

type Adapters = {
  readVerifiedCredential: (identity: Identity, signal: AbortSignal) => Promise<Credential | null>;
  request: (url: string, init: RequestInit) => Promise<CatalogResponse>;
  nowSeconds: () => number;
};

const MODELS_URL = "https://api.openai.com/v1/models";
const ISSUER = "https://auth.openai.com";

function discard(response: CatalogResponse) {
  try {
    if (response.body) void response.body.cancel().catch(() => undefined);
  } catch {
    // Cleanup cannot expose adapter errors.
  }
}

/**
 * Prepare one fixed catalog request only after the trusted, account-scoped
 * credential source returns a current grant. No default fetch, token store,
 * refresh, fallback or retries. The request adapter must honor redirect:error.
 */
export function createChatGptPlanModelTransport(adapters: Adapters): OpenCatalog {
  return async (identity, signal) => {
    try {
      if (signal.aborted || identity.issuer !== ISSUER) throw new Error();
      const entry = await adapters.readVerifiedCredential(identity, signal);
      const now = adapters.nowSeconds();
      if (signal.aborted || !entry || entry.identity.issuer !== identity.issuer ||
          entry.identity.clientId !== identity.clientId || entry.identity.subject !== identity.subject ||
          !Array.isArray(entry.scopes) || !entry.scopes.includes("chatgpt.tokens.use.direct") ||
          !entry.scopes.includes("resource.invoke") || !Number.isFinite(now) || now < 0 ||
          !Number.isSafeInteger(entry.expiresAtSeconds) || entry.expiresAtSeconds <= now ||
          typeof entry.accessToken !== "string" || entry.accessToken.length > 8192 ||
          !/^[A-Za-z0-9._~+/-]+=*$/.test(entry.accessToken) || /[\s\u0000-\u001f\u007f]/u.test(entry.accessToken)) {
        throw new Error();
      }

      const response = await adapters.request(MODELS_URL, {
        method: "GET",
        headers: { Accept: "application/json", Authorization: "Bearer " + entry.accessToken },
        redirect: "error", credentials: "omit", cache: "no-store", signal,
      });
      if (signal.aborted || response.redirected !== false || response.url !== MODELS_URL) {
        discard(response);
        throw new Error();
      }
      return response;
    } catch {
      throw new Error(signal.aborted ? "ChatGPT model transport cancelled" : "ChatGPT model transport unavailable");
    }
  };
}
