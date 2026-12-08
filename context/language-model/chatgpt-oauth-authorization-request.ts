import type { createChatGptOAuthAttempt } from "./chatgpt-oauth-attempt";

type PreparedAttempt = Awaited<ReturnType<ReturnType<typeof createChatGptOAuthAttempt>["begin"]>>;

const AUTHORIZE = "https://auth.openai.com/api/accounts/authorize";
const RESOURCE = "https://api.openai.com/v1";
const DYNAMIC_CLIENT = "dynamic_agent_client";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const UUID_HOST = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const URL_256 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

const exactly = (pattern: RegExp, value: string) => typeof value === "string" && pattern.exec(value)?.[0] === value;

/**
 * Format the OSS ChatGPT plan consent URL, without opening it.
 * The caller must own the already-bound listener and supply its persisted host ID.
 * Keep the result in memory; do not log it or hand it to the local QA fixture.
 * https://developers.openai.com/siwc/token-sharing-open-source/sign-in
 */
export function prepareChatGptPlanAuthorization(attempt: PreparedAttempt, hostId: string): string {
  const { redirectUri, state, nonce, challenge, authorizationClientId } = attempt;
  const redirect = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/auth\/callback$/.exec(redirectUri);
  if (!redirect || redirect[0] !== redirectUri || Number(redirect[1]) < 1024 || Number(redirect[1]) > 65535) {
    throw new Error("Invalid ChatGPT plan callback");
  }
  if (!exactly(UUID_HOST, hostId) || !exactly(URL_256, state) ||
      !exactly(URL_256, nonce) || !exactly(URL_256, challenge) ||
      !exactly(/^[A-Za-z0-9_-]{1,160}$/, authorizationClientId)) {
    throw new Error("Invalid ChatGPT plan authorization parameters");
  }
  const query = new URLSearchParams({
    client_id: authorizationClientId,
    ext_agent_host_id: hostId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: challenge,
  });
  if (authorizationClientId === DYNAMIC_CLIENT) query.set("agent_name_hint", "DualMind");
  return AUTHORIZE + "?" + query.toString();
}
