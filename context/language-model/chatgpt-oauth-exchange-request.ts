const TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
const PLAN_RESOURCE = "https://api.openai.com/v1";

type LoopbackCode = {
  code: string;
  verifier: string;
  redirectUri: string;
  clientId: string;
};

/** Prepare the OSS sign-in exchange after the one-time callback succeeds. No I/O. */
export function prepareChatGptCodeExchange(input: LoopbackCode, signal: AbortSignal) {
  const { code, verifier, redirectUri, clientId } = input;
  if (typeof clientId !== "string" || clientId === "dynamic_agent_client" ||
      !/^[A-Za-z0-9_-]{1,160}$/.test(clientId)) {
    throw new Error("Missing issued ChatGPT client");
  }
  if (typeof code !== "string" || !/^[!-~]{1,2048}$/.test(code) ||
      typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    throw new Error("Invalid authorization code or verifier");
  }
  const redirect = typeof redirectUri === "string" &&
    /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/auth\/callback$/.exec(redirectUri);
  if (!redirect || Number(redirect[1]) < 1024 || Number(redirect[1]) > 65535) {
    throw new Error("Invalid loopback callback");
  }
  if (signal.aborted) throw new Error("Authorization exchange canceled");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: PLAN_RESOURCE,
  });
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    redirect: "error",
    body: body.toString(),
    signal,
  };
  return { url: TOKEN_URL, init };
}
