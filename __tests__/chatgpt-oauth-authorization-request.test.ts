import { prepareChatGptPlanAuthorization } from "../context/language-model/chatgpt-oauth-authorization-request";

const host = "urn:uuid:12345678-1234-4222-8333-123456789abc";
const attempt = {
  redirectUri: "http://127.0.0.1:1455/auth/callback",
  state: "A".repeat(43),
  nonce: "E".repeat(43),
  challenge: "M".repeat(43),
  authorizationClientId: "dynamic_agent_client",
};

test("formats ChatGPT plan consent without account hints or exchange secrets", () => {
  const url = new URL(prepareChatGptPlanAuthorization(attempt, host));
  expect(url.origin + url.pathname).toBe("https://auth.openai.com/api/accounts/authorize");
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => { params[key] = value; });
  expect(params).toEqual({
    client_id: "dynamic_agent_client",
    ext_agent_host_id: host,
    response_type: "code",
    redirect_uri: attempt.redirectUri,
    scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    resource: "https://api.openai.com/v1",
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge_method: "S256",
    code_challenge: attempt.challenge,
    agent_name_hint: "DualMind",
  });
});

test("uses the issued client and same host for reauthorization without a name hint", () => {
  const url = new URL(prepareChatGptPlanAuthorization({
    ...attempt, redirectUri: "http://127.0.0.1:65535/auth/callback", authorizationClientId: "oaiapp_fixture_1",
  }, host));
  expect(url.searchParams.get("client_id")).toBe("oaiapp_fixture_1");
  expect(url.searchParams.get("ext_agent_host_id")).toBe(host);
  expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:65535/auth/callback");
  expect(url.searchParams.has("agent_name_hint")).toBe(false);
});

test.each([
  "http://localhost:1455/auth/callback", "http://127.0.0.1:1455/callback",
  "http://127.0.0.1:1455/auth/callback?qa_state=fake", "http://127.0.0.1:1455/auth/callback\n",
  "http://127.0.0.1:1023/auth/callback", "http://127.0.0.1:65536/auth/callback",
])("rejects a noncanonical callback: %s", redirectUri => {
  expect(() => prepareChatGptPlanAuthorization({ ...attempt, redirectUri }, host)).toThrow("callback");
});

test("rejects nonopaque host IDs and malformed attempt values", () => {
  expect(() => prepareChatGptPlanAuthorization(attempt, undefined as unknown as string)).toThrow("parameters");
  expect(() => prepareChatGptPlanAuthorization(attempt, "identifying@example.invalid")).toThrow("parameters");
  expect(() => prepareChatGptPlanAuthorization({ ...attempt, state: attempt.state + "\n" }, host)).toThrow("parameters");
  expect(() => prepareChatGptPlanAuthorization({ ...attempt, challenge: "B".repeat(43) }, host)).toThrow("parameters");
  expect(() => prepareChatGptPlanAuthorization({ ...attempt, authorizationClientId: "bad&scope=other" }, host))
    .toThrow("parameters");
});
