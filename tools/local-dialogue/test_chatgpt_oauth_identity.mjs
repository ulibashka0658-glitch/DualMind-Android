import assert from "node:assert/strict";
import { test } from "node:test";
import { exchangeAndStoreChatGptIdentity } from "../../context/language-model/chatgpt-oauth-identity.ts";

const callback = Object.freeze({
  kind: "registration-candidate", candidateClientId: "oaiapp_fixture", nonce: "nonce-fixture",
  redirectUri: "http://127.0.0.1:1455/auth/callback", code: "fixture-code", verifier: "fixture-verifier",
});
const claims = Object.freeze({
  iss: "https://auth.openai.com", exp: 101, sub: "fixture-user",
  aud: callback.candidateClientId, nonce: callback.nonce,
});

function fixture(overrides = {}) {
  const writes = [];
  let exchanges = 0;
  let verifications = 0;
  return {
    writes,
    counters: () => [exchanges, verifications],
    deps: {
      exchange: async (request) => {
        exchanges++;
        assert.equal(request.clientId, callback.candidateClientId);
        assert.equal(request.verifier, callback.verifier);
        assert.equal(request.redirectUri, callback.redirectUri);
        return { idToken: "fixture-token" };
      },
      verifySignature: async (token) => {
        verifications++;
        assert.equal(token, "fixture-token");
        return claims;
      },
      saveIdentity: async (identity) => { writes.push(identity); },
      nowSeconds: () => 100,
      ...overrides,
    },
  };
}

test("persists an identity only after exchange and verification", async () => {
  const f = fixture();
  await exchangeAndStoreChatGptIdentity(callback, f.deps);
  assert.deepEqual(f.counters(), [1, 1]);
  assert.deepEqual(f.writes, [{ issuer: claims.iss, clientId: claims.aud, subject: claims.sub }]);
});

test("wrong audience, issuer, nonce, or expiration prevents persistence", async () => {
  for (const [claim, value, reason] of [
    ["aud", "oaiapp_other", /audience/], ["azp", "oaiapp_other", /audience/],
    ["iss", "https://other.invalid", /issuer/], ["nonce", "different", /nonce/],
    ["exp", 100, /Expired/],
  ]) {
    const f = fixture({ verifySignature: async () => ({ ...claims, [claim]: value }) });
    await assert.rejects(exchangeAndStoreChatGptIdentity(callback, f.deps), reason);
    assert.deepEqual(f.writes, []);
  }
});

test("failed exchange or signature check never persists", async () => {
  for (const step of ["exchange", "verifySignature"]) {
    const f = fixture({ [step]: async () => { throw new Error("rejected"); } });
    await assert.rejects(exchangeAndStoreChatGptIdentity(callback, f.deps), /rejected/);
    if (step === "exchange") assert.equal(f.counters()[1], 0);
    assert.deepEqual(f.writes, []);
  }
});

test("reauthorization never switches the saved account", async () => {
  const f = fixture();
  const known = { ...callback, kind: "code", clientId: callback.candidateClientId };
  await assert.rejects(exchangeAndStoreChatGptIdentity(known, f.deps), /Saved account required/);
  assert.deepEqual(f.counters(), [0, 0]);
  await assert.rejects(exchangeAndStoreChatGptIdentity(known, f.deps, "other-account"), /account/);
  assert.deepEqual(f.writes, []);
});
