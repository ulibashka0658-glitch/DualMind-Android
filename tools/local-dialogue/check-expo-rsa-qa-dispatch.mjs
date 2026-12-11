import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalRsaDispatch } from "./expo-rsa-qa-dispatch.ts";

const settle = () => new Promise(resolve => setImmediate(resolve));

test("an effect cleaned up before dispatch can remount and verify once without using timers", async () => {
  const reported = [], signals = [];
  const start = createLocalRsaDispatch(async (signal) => { signals.push(signal); }, (phase) => reported.push(phase));
  const abandon = start();
  abandon();
  const stop = start();
  start();
  assert.deepEqual(reported, []);
  await settle();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  assert.deepEqual(reported, ["dispatch"]);
  stop();
  await settle();
  assert.equal(signals[0].aborted, true);
});

test("rejection after teardown is ignored; the same launch does not dispatch again", async () => {
  const reported = [];
  let reject, signal;
  const start = createLocalRsaDispatch((current) => new Promise((_, fail) => {
    signal = current;
    reject = fail;
  }), (phase) => reported.push(phase));
  const stop = start();
  await settle();
  assert.equal(signal.aborted, false);
  stop();
  assert.equal(signal.aborted, true);
  reject(new Error("details never logged"));
  start();
  await settle();
  assert.deepEqual(reported, ["dispatch"]);
});

test("reports a normalized failure for the current un-aborted probe", async () => {
  const reported = [];
  const start = createLocalRsaDispatch(async () => { throw new Error("details never logged"); },
    (phase) => reported.push(phase));
  start();
  await settle();
  assert.deepEqual(reported, ["dispatch", "failed"]);
});
