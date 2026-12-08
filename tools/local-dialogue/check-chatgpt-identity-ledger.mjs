import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createChatGptIdentityLedger } from "../../context/language-model/chatgpt-identity-ledger.ts";

const identity = subject => ({ issuer: "https://fixture.invalid", clientId: "test-client", subject });

async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  function connection(beforeRun = async () => {}) {
    return {
      async execAsync(statement) { sql.exec(statement); },
      async getFirstAsync(statement, ...params) { return sql.prepare(statement).get(...params) ?? null; },
      async runAsync(statement, ...params) {
        await beforeRun();
        return sql.prepare(statement).run(...params);
      },
    };
  }
  const main = await createChatGptIdentityLedger(connection());
  return { main, open: hook => createChatGptIdentityLedger(connection(hook)) };
}

test("late older commit cannot replace the newer identity", async t => {
  const { main, open } = await fixture(t);
  const peer = await open();
  const a = await peer.begin();
  const b = await main.begin();
  assert.ok(b > a);
  assert.equal(await main.commit(b, identity("B")), true);
  assert.equal(await peer.commit(a, identity("A")), false);
  assert.equal((await peer.read()).subject, "B");
});

test("cancel wins against a commit waiting to issue its SQL statement", async t => {
  const { main, open } = await fixture(t);
  const prior = await main.begin();
  assert.equal(await main.commit(prior, identity("prior")), true);
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const delayed = await open(async () => { entered.resolve(); await gate.promise; });
  const a = await delayed.begin();
  const result = delayed.commit(a, identity("A"));
  try {
    await entered.promise;
    assert.equal(await main.cancel(a), true);
  } finally { gate.resolve(); }
  assert.equal(await result, false);
  assert.equal((await main.read()).subject, "prior");
});

test("a stale cancel does not cancel the newest revision; a revision publishes once", async t => {
  const { main, open } = await fixture(t);
  const peer = await open();
  const a = await main.begin();
  const b = await peer.begin();
  assert.equal(await main.cancel(a), false);
  const outcomes = await Promise.all([
    peer.commit(b, identity("B")), main.commit(b, identity("duplicate")),
  ]);
  assert.equal(outcomes.filter(Boolean).length, 1);
  assert.notEqual(await main.read(), null);
});
