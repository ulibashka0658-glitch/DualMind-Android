import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { prepareBoundChatGptPlanAttempt } from "../context/language-model/chatgpt-oauth-bound-attempt";
import { finishChatGptPlanIdentity } from "../context/language-model/chatgpt-oauth-finish";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const clientId = "oaiapp_fixture";
const scope = "openid chatgpt.tokens.use.direct resource.invoke";

async function setup() {
  const events: string[] = [];
  const commits: unknown[] = [];
  const sent: Array<{ url: string; fields: URLSearchParams }> = [];
  const controller = new AbortController();
  const attempt = await prepareBoundChatGptPlanAttempt({
    listener: { address: "127.0.0.1", port: 43210, close: () => { events.push("closed"); } },
    client: { kind: "register" },
    hostId: "urn:uuid:12345678-1234-4222-8333-123456789abc",
    signal: controller.signal,
    crypto: { random32: () => randomBytes(32), sha256: async value => createHash("sha256").update(value).digest() },
    now: () => 0,
  });
  const auth = new URL(attempt.authorizationUrl).searchParams;
  const callback = (fields: Record<string, string>) => auth.get("redirect_uri") + "?" +
    new URLSearchParams({ state: auth.get("state")!, ...fields }).toString();
  const valid = callback({ code: "synthetic", client_id: clientId });

  function token(nonce: string) {
    const payload = b64({ iss: "https://auth.openai.com", aud: clientId, nonce, exp: 121, sub: "test-subject" });
    const data = b64({ alg: "RS256" }) + "." + payload;
    return data + "." + sign("RSA-SHA256", Buffer.from(data), keys.privateKey).toString("base64url");
  }
  async function checkSignature(value: string) {
    events.push("signature");
    const [header, payload, signature] = value.split(".");
    const data = header + "." + payload;
    if (!verify("RSA-SHA256", Buffer.from(data), keys.publicKey, Buffer.from(signature, "base64url"))) {
      throw new Error("Untrusted fixture signature");
    }
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  }

  const finish = (options?: { url?: string; nonce?: string; cancelOnVerify?: boolean }) =>
    finishChatGptPlanIdentity(attempt, options?.url ?? valid, controller.signal, {
      nowSeconds: () => 100,
      async request(url, init) {
        events.push("exchange");
        sent.push({ url, fields: new URLSearchParams(String(init.body)) });
        return new Response(JSON.stringify({ scope, id_token: token(options?.nonce ?? auth.get("nonce")!) }),
          { headers: { "content-type": "application/json" } });
      },
      verifySignature(value) {
        if (options?.cancelOnVerify) controller.abort();
        return checkSignature(value);
      },
      commitIdentity(identity) {
        events.push("commit");
        commits.push(identity);
        return undefined;
      },
    });
  return { auth, callback, attempt, controller, events, sent, commits, finish };
}

test("closes the bound listener before one exchange and commits only verified metadata", async () => {
  const t = await setup();
  expect(await t.finish()).toBe("verified");
  await expect(t.finish()).rejects.toThrow("no longer active");
  expect(t.events).toEqual(["closed", "exchange", "signature", "commit"]);
  expect(t.sent).toHaveLength(1);
  const { url, fields } = t.sent[0];
  expect(url).toBe("https://auth.openai.com/api/accounts/oauth/token");
  expect(fields.get("redirect_uri")).toBe(t.auth.get("redirect_uri"));
  expect(fields.get("client_id")).toBe(clientId);
  expect(createHash("sha256").update(fields.get("code_verifier")!).digest("base64url"))
    .toBe(t.auth.get("code_challenge"));
  expect(t.commits).toEqual([{ issuer: "https://auth.openai.com", clientId, subject: "test-subject" }]);
});

test("wrong state does not touch the exchange, then denial closes without persisting", async () => {
  const t = await setup();
  try {
    await expect(t.finish({ url: t.callback({ state: "wrong", code: "synthetic", client_id: clientId }) }))
      .rejects.toThrow("state");
    expect(t.events).toEqual([]);
    expect(await t.finish({ url: t.callback({ error: "access_denied" }) })).toBe("denied");
    expect(t.events).toEqual(["closed"]);
    expect(t.commits).toEqual([]);
  } finally { t.attempt.cancel(); }
});

test("signed response for a different nonce cannot publish an identity", async () => {
  const t = await setup();
  await expect(t.finish({ nonce: "some-other-attempt" })).rejects.toThrow("nonce");
  expect(t.events).toEqual(["closed", "exchange", "signature"]);
  expect(t.commits).toEqual([]);
});

test("abort after callback acceptance blocks verified identity publication", async () => {
  const t = await setup();
  await expect(t.finish({ cancelOnVerify: true })).rejects.toThrow("ChatGPT sign-in canceled");
  expect(t.events).toEqual(["closed", "exchange", "signature"]);
  expect(t.commits).toEqual([]);
});
