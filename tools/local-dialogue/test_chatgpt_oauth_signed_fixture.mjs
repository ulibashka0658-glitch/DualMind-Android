import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { test } from "node:test";
import { createChatGptOAuthAttempt } from "../../context/language-model/chatgpt-oauth-attempt.ts";
import { exchangeAndStoreChatGptIdentity } from "../../context/language-model/chatgpt-oauth-identity.ts";

// Isolated signing keys and provider substitute. Never use as a runtime JWKS adapter.
const trusted = generateKeyPairSync("rsa", { modulusLength: 2048 });
const unrelated = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = [{ ...trusted.publicKey.export({ format: "jwk" }), kid: "local-trusted", alg: "RS256" }];
const encode = (object) => Buffer.from(JSON.stringify(object)).toString("base64url");
const decode = (segment) => JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));

function issue(claims, { kid = "local-trusted", key = trusted.privateKey } = {}) {
  const data = encode({ alg: "RS256", kid }) + "." + encode(claims);
  return data + "." + sign("RSA-SHA256", Buffer.from(data), key).toString("base64url");
}

async function verifyFixture(jws) {
  const parts = jws.split(".");
  if (parts.length !== 3) throw new Error("malformed fixture");
  const [headerPart, claimsPart, signature] = parts;
  const header = decode(headerPart);
  const keys = jwks.filter((key) => key.kid === header.kid && key.alg === header.alg);
  if (header.alg !== "RS256" || keys.length !== 1) throw new Error("unknown fixture key");
  const publicKey = createPublicKey({ key: keys[0], format: "jwk" });
  if (!verify("RSA-SHA256", Buffer.from(headerPart + "." + claimsPart),
    publicKey, Buffer.from(signature, "base64url"))) throw new Error("invalid fixture signature");
  return decode(claimsPart);
}

async function startFixture() {
  const flow = createChatGptOAuthAttempt({
    random32: () => randomBytes(32),
    sha256: async (value) => createHash("sha256").update(value).digest(),
  }, () => 0);
  const attempt = await flow.begin(1455, { kind: "register" });
  const url = new URL(attempt.redirectUri);
  url.searchParams.set("state", attempt.state);
  url.searchParams.set("client_id", "oaiapp_fixture");
  url.searchParams.set("code", "fixture-code");
  const writes = [];
  let exchanges = 0;
  let transform = (claims) => issue(claims);
  const deps = {
    exchange: async (request) => {
      exchanges++;
      assert.equal(request.code, "fixture-code");
      assert.equal(request.clientId, "oaiapp_fixture");
      assert.equal(createHash("sha256").update(request.verifier).digest("base64url"), attempt.challenge);
      return { idToken: transform({ iss: "https://auth.openai.com", aud: request.clientId,
        nonce: attempt.nonce, exp: 101, sub: "fixture-user" }) };
    },
    verifySignature: verifyFixture,
    nowSeconds: () => 100,
    saveIdentity: async (identity) => { writes.push(identity); },
  };
  return {
    use: async () => exchangeAndStoreChatGptIdentity(flow.complete(url.toString()), deps),
    writes, count: () => exchanges, change: (fn) => { transform = fn; },
  };
}

test("single callback wins during a competing callback and verifies a real fixture signature", async () => {
  const fixture = await startFixture();
  const results = await Promise.allSettled([fixture.use(), fixture.use()]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(fixture.count(), 1);
  assert.deepEqual(fixture.writes, [{ issuer: "https://auth.openai.com",
    clientId: "oaiapp_fixture", subject: "fixture-user" }]);
});

test("unknown key, wrong signature, expired token, or wrong nonce cannot persist", async () => {
  for (const [fn, reason] of [
    [(claims) => issue(claims, { kid: "unknown" }), /key/],
    [(claims) => issue(claims, { key: unrelated.privateKey }), /signature/],
    [(claims) => issue({ ...claims, exp: 100 }), /Expired/],
    [(claims) => issue({ ...claims, nonce: "changed" }), /nonce/],
  ]) {
    const fixture = await startFixture();
    fixture.change(fn);
    await assert.rejects(fixture.use(), reason);
    assert.deepEqual(fixture.writes, []);
  }
});
