import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { createChatGptOAuthAttempt } from "../../context/language-model/chatgpt-oauth-attempt.ts";

const digest = async (value) => createHash("sha256").update(value).digest();
const crypto = { random32: () => randomBytes(32), sha256: digest };
const make = (now = () => 0) => createChatGptOAuthAttempt(crypto, now);
const callback = ({ redirectUri, state }, fields = "code=test-code&client_id=oaiapp_mock") =>
  redirectUri + "?state=" + state + "&" + fields;

test("binds S256 to this verifier and consumes the attempt once", async () => {
  const flow = make();
  const begin = await flow.begin(1455);
  assert.equal(Object.hasOwn(begin, "verifier"), false);
  assert.equal(begin.state.length, 43);
  const completed = flow.complete(callback(begin));
  assert.equal(completed.nonce, begin.nonce);
  assert.equal(completed.redirectUri, begin.redirectUri);
  assert.equal((await digest(completed.verifier)).toString("base64url"), begin.challenge);
  assert.throws(() => flow.complete(callback(begin)), /No active/);
});

test("rejects foreign origin, wrong state, and duplicate fields without consuming the attempt", async () => {
  const flow = make();
  const begin = await flow.begin(1455);
  for (const url of [callback(begin).replace(":1455", ":1456"),
                     callback(begin).replace(begin.state, "incorrect"),
                     callback(begin, "code=a&code=b&client_id=oaiapp_mock")]) {
    assert.throws(() => flow.complete(url));
  }
  assert.equal(flow.complete(callback(begin)).kind, "code");
});

test("denial is explicit and one-time", async () => {
  const flow = make();
  const begin = await flow.begin(1455);
  assert.deepEqual(flow.complete(callback(begin, "error=access_denied")), { kind: "denied" });
  assert.throws(() => flow.complete(callback(begin)), /No active/);
});

test("shows no pending authorization after expiry or user cancellation", async () => {
  let time = 0;
  const flow = make(() => time);
  const begin = await flow.begin(1455);
  time = 180_000;
  assert.throws(() => flow.complete(callback(begin)), /No active/);
  const next = await flow.begin(1456);
  flow.cancel();
  assert.throws(() => flow.complete(callback(next)), /No active/);
});

test("cannot start twice and cancelled hash cannot resurrect the attempt", async () => {
  let finish;
  const flow = createChatGptOAuthAttempt({
    ...crypto, sha256: () => new Promise((resolve) => { finish = resolve; }),
  }, () => 0);
  const begin = flow.begin(1455);
  await assert.rejects(flow.begin(1455), /already active/);
  flow.cancel();
  finish(Buffer.alloc(32));
  await assert.rejects(begin, /no longer active/);
});
