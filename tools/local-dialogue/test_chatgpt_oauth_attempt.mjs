import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { createChatGptOAuthAttempt } from "../../context/language-model/chatgpt-oauth-attempt.ts";

const digest = async (value) => createHash("sha256").update(value).digest();
const crypto = { random32: () => randomBytes(32), sha256: digest };
const register = { kind: "register" };
const make = (now = () => 0) => createChatGptOAuthAttempt(crypto, now);
const callback = ({ redirectUri, state }, fields = "code=test-code&client_id=oaiapp_mock") =>
  redirectUri + "?state=" + state + "&" + fields;

test("binds S256 to this verifier and consumes the attempt once", async () => {
  const flow = make();
  const begin = await flow.begin(1455, register);
  assert.equal(Object.hasOwn(begin, "verifier"), false);
  assert.equal(begin.state.length, 43);
  const completed = flow.complete(callback(begin));
  assert.equal(begin.authorizationClientId, "dynamic_agent_client");
  assert.equal(completed.kind, "registration-candidate");
  assert.equal(completed.candidateClientId, "oaiapp_mock");
  assert.equal(completed.nonce, begin.nonce);
  assert.equal(completed.redirectUri, begin.redirectUri);
  assert.equal((await digest(completed.verifier)).toString("base64url"), begin.challenge);
  assert.throws(() => flow.complete(callback(begin)), /No active/);
});

test("rejects foreign origin, wrong state, and duplicate fields without consuming the attempt", async () => {
  const flow = make();
  const begin = await flow.begin(1455, register);
  for (const url of [callback(begin).replace(":1455", ":1456"),
                     callback(begin).replace(begin.state, "incorrect"),
                     callback(begin, "code=a&code=b&client_id=oaiapp_mock")]) {
    assert.throws(() => flow.complete(url));
  }
  assert.equal(flow.complete(callback(begin)).kind, "registration-candidate");
});

test("denial is explicit and one-time", async () => {
  const flow = make();
  const begin = await flow.begin(1455, register);
  assert.deepEqual(flow.complete(callback(begin, "error=access_denied")), { kind: "denied" });
  assert.throws(() => flow.complete(callback(begin)), /No active/);
});

test("shows no pending authorization after expiry or user cancellation", async () => {
  let time = 0;
  const flow = make(() => time);
  const begin = await flow.begin(1455, register);
  time = 180_000;
  assert.throws(() => flow.complete(callback(begin)), /No active/);
  const next = await flow.begin(1456, register);
  flow.cancel();
  assert.throws(() => flow.complete(callback(next)), /No active/);
});

test("cannot start twice and cancelled hash cannot resurrect the attempt", async () => {
  let finish;
  const flow = createChatGptOAuthAttempt({
    ...crypto, sha256: () => new Promise((resolve) => { finish = resolve; }),
  }, () => 0);
  const begin = flow.begin(1455, register);
  await assert.rejects(flow.begin(1455, register), /already active/);
  flow.cancel();
  finish(Buffer.alloc(32));
  await assert.rejects(begin, /no longer active/);
});


test("registered attempt rejects client substitution despite matching state", async () => {
  const flow = make();
  const config = { kind: "reauthorize", clientId: "oaiapp_saved" };
  const begin = await flow.begin(1455, config);
  config.clientId = "oaiapp_modified";
  assert.equal(begin.authorizationClientId, "oaiapp_saved");
  for (const id of ["", "oaiapp_other", "oaiapp_modified"]) {
    assert.throws(() => flow.complete(callback(begin, "code=test-code&client_id=" + id)), /does not match/);
  }
  const done = flow.complete(callback(begin, "code=test-code"));
  assert.equal(done.kind, "code");
  assert.equal(done.clientId, "oaiapp_saved");
});

test("matching issued ID is accepted but initial registration must return a real candidate", async () => {
  const flow = make();
  const first = await flow.begin(1455, register);
  for (const fields of ["code=abc", "code=abc&client_id=dynamic_agent_client"]) {
    assert.throws(() => flow.complete(callback(first, fields)), /registered OAuth client/);
  }
  flow.cancel();
  const known = await flow.begin(1455, { kind: "reauthorize", clientId: "oaiapp_saved" });
  assert.equal(flow.complete(callback(known, "code=abc&client_id=oaiapp_saved")).clientId, "oaiapp_saved");
});
