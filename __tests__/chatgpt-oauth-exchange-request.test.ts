import { prepareChatGptCodeExchange } from "../context/language-model/chatgpt-oauth-exchange-request";

const attempt = {
  clientId: "oaiapp_fixture",
  code: "synthetic+code/&?",
  verifier: "a".repeat(43),
  redirectUri: "http://127.0.0.1:1455/auth/callback",
};

test("pins the endpoint, scope resource and exact callback without an app secret", () => {
  const { signal } = new AbortController();
  const { url, init } = prepareChatGptCodeExchange(attempt, signal);
  expect(url).toBe("https://auth.openai.com/api/accounts/oauth/token");
  expect(init).toMatchObject({
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
    grant_type: "authorization_code", client_id: attempt.clientId, code: attempt.code,
    code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource: "https://api.openai.com/v1",
  });
});

test("rejects alternate hosts, callback paths and ambiguous ports", () => {
  for (const redirectUri of [
    "http://localhost:1455/auth/callback", "https://127.0.0.1:1455/auth/callback",
    "http://127.0.0.1:1455/callback", "http://127.0.0.1:01455/auth/callback",
    "http://127.0.0.1:65536/auth/callback", "http://127.0.0.1:1455/auth/callback?x=1",
  ]) {
    expect(() => prepareChatGptCodeExchange({ ...attempt, redirectUri }, new AbortController().signal))
      .toThrow("Invalid loopback callback");
  }
});

test("rejects the registration placeholder, malformed verifier and canceled exchange", () => {
  const abort = new AbortController();
  expect(() => prepareChatGptCodeExchange({ ...attempt, clientId: "dynamic_agent_client" }, abort.signal))
    .toThrow("Missing issued ChatGPT client");
  expect(() => prepareChatGptCodeExchange({ ...attempt, verifier: "short" }, abort.signal))
    .toThrow("Invalid authorization code or verifier");
  abort.abort();
  expect(() => prepareChatGptCodeExchange(attempt, abort.signal)).toThrow("Authorization exchange canceled");
});
