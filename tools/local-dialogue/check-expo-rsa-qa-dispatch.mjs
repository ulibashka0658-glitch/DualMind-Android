import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalRsaDispatch } from "./expo-rsa-qa-dispatch.ts";
import { checkAppCustomTabs } from "./expo-rsa-tabs-qa.ts";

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

test("requires a shared browser and service candidate without exposing package names", async () => {
  const available = { browserPackages: ["local.qa.browser"], servicePackages: ["local.qa.browser"] };
  assert.equal(await checkAppCustomTabs(async () => available), "candidate-present");
  assert.equal(await checkAppCustomTabs(async () => ({ ...available, servicePackages: ["local.qa.other"] })), "no-candidate");
  assert.equal(await checkAppCustomTabs(async () => ({ browserPackages: [], servicePackages: [] })), "no-candidate");
  assert.equal(await checkAppCustomTabs(async () => ({ ...available, servicePackages: [17] })), "inconclusive");
});

test("normalizes native rejection and a stalled query", async () => {
  assert.equal(await checkAppCustomTabs(async () => { throw new Error("raw native package data"); }), "inconclusive");
  assert.equal(await checkAppCustomTabs(() => new Promise(() => {}), 8), "inconclusive");
});
