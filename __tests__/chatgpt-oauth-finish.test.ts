import { createChatGptOAuthAttempt } from "../context/language-model/chatgpt-oauth-attempt";
import { finishChatGptPlanIdentity } from "../context/language-model/chatgpt-oauth-finish";

async function setup() {
  let seq = 0;
  const attempt = createChatGptOAuthAttempt({
    random32: () => new Uint8Array(32).fill(++seq),
    sha256: async () => new Uint8Array(32).fill(5),
  }, () => 0);
  const started = await attempt.begin(1455, { kind: "register" });
  const makeUrl = (fields: Record<string, string>) => started.redirectUri + "?" +
    new URLSearchParams({ state: started.state, ...fields }).toString();
  const valid = makeUrl({ code: "synthetic", client_id: "oaiapp_fixture" });
  const controller = new AbortController();
  const scope = "openid chatgpt.tokens.use.direct resource.invoke";
  const request = jest.fn(async (_url: string, _init: RequestInit) =>
    new Response(JSON.stringify({ scope, id_token: "fixture-not-a-token" }),
      { headers: { "content-type": "application/json" } }));
  const verifySignature = jest.fn(async () => ({
    iss: "https://auth.openai.com", aud: "oaiapp_fixture", nonce: started.nonce,
    exp: 121, sub: "test-subject",
  }));
  const saveIdentity = jest.fn(async () => {});
  const finish = (url = valid) => finishChatGptPlanIdentity(attempt, url, controller.signal,
    { request, verifySignature, saveIdentity, nowSeconds: () => 100 });
  return { request, verifySignature, saveIdentity, finish, makeUrl, controller };
}

test("a valid callback exchanges once and commits only the verified identity", async () => {
  const t = await setup();
  await expect(t.finish()).resolves.toBe("verified");
  await expect(t.finish()).rejects.toThrow("No active OAuth attempt");
  expect(t.request).toHaveBeenCalledTimes(1);
  expect(t.request.mock.calls[0][0]).toBe("https://auth.openai.com/api/accounts/oauth/token");
  expect(t.saveIdentity).toHaveBeenCalledWith({
    issuer: "https://auth.openai.com", clientId: "oaiapp_fixture", subject: "test-subject",
  });
});

test("canceling consent never exchanges or persists", async () => {
  const t = await setup();
  await expect(t.finish(t.makeUrl({ error: "access_denied" }))).resolves.toBe("denied");
  expect(t.request).not.toHaveBeenCalled();
  expect(t.saveIdentity).not.toHaveBeenCalled();
});

test.each([
  JSON.stringify({ scope: "openid", id_token: "fixture" }),
  "x".repeat(65537),
])("unusable token response cannot reach verification or persistence", async body => {
  const t = await setup();
  t.request.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "application/json" } }));
  await expect(t.finish()).rejects.toThrow("could not be verified");
  expect(t.verifySignature).not.toHaveBeenCalled();
  expect(t.saveIdentity).not.toHaveBeenCalled();
});

test("late signature verification after abort cannot commit identity", async () => {
  const t = await setup();
  const verify = t.verifySignature.getMockImplementation()!;
  t.verifySignature.mockImplementationOnce(async () => {
    t.controller.abort();
    return verify();
  });
  await expect(t.finish()).rejects.toThrow("ChatGPT sign-in canceled");
  expect(t.saveIdentity).not.toHaveBeenCalled();
});
