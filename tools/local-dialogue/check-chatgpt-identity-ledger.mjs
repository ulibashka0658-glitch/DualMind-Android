import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { createChatGptIdentityLedger } from "../../context/language-model/chatgpt-identity-ledger.ts";

const identity = subject => ({ issuer: "https://fixture.invalid", clientId: "test-client", subject });

function connection(sql, beforeRun = async () => {}) {
  return {
    async execAsync(statement) { sql.exec(statement); },
    async getFirstAsync(statement, ...params) { return sql.prepare(statement).get(...params) ?? null; },
    async runAsync(statement, ...params) {
      await beforeRun();
      return sql.prepare(statement).run(...params);
    },
  };
}

async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const main = await createChatGptIdentityLedger(connection(sql));
  return { main, open: hook => createChatGptIdentityLedger(connection(sql, hook)) };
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

test("reopening a file preserves the verified identity but recovery invalidates pending writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dualmind-ledger-"));
  const file = join(dir, "identity-test.sqlite");
  let handles = [];
  function open() {
    const db = new DatabaseSync(file);
    handles.push(db);
    return createChatGptIdentityLedger(connection(db));
  }
  function closeAll() {
    for (const db of handles) db.close();
    handles = [];
  }
  try {
    const before = await open();
    const first = await before.begin();
    assert.equal(await before.commit(first, identity("previous")), true);
    const interrupted = await before.begin();
    closeAll();

    const after = await open();
    const peer = await open();
    assert.equal((await after.read()).subject, "previous");
    assert.equal(await after.recoverInterruptedAttempt(), true);
    assert.equal(await after.recoverInterruptedAttempt(), false);
    assert.equal(await peer.commit(interrupted, identity("interrupted")), false);
    const fresh = await peer.begin();
    assert.ok(fresh > interrupted);
    assert.equal(await after.commit(fresh, identity("fresh")), true);
    assert.equal(await peer.cancel(fresh), false);
    assert.equal((await peer.read()).subject, "fresh");
  } finally {
    closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writer contention rejects distinctly from a stale revision without retrying", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dualmind-ledger-busy-"));
  const file = join(dir, "identity-test.sqlite");
  let owner, contender, locked = false;
  try {
    owner = new DatabaseSync(file);
    contender = new DatabaseSync(file);
    contender.exec("PRAGMA busy_timeout = 0");
    const previous = await createChatGptIdentityLedger(connection(owner));
    let writes = 0;
    const competing = await createChatGptIdentityLedger(connection(contender, async () => { writes++; }));
    const first = await previous.begin();
    assert.equal(await previous.commit(first, identity("previous")), true);
    const pending = await competing.begin();

    owner.exec("BEGIN IMMEDIATE");
    locked = true;
    const isBusy = error => error?.errcode === 5;
    await assert.rejects(competing.commit(pending, identity("blocked")), isBusy);
    await assert.rejects(competing.cancel(pending), isBusy);
    assert.equal(writes, 2);
    owner.exec("ROLLBACK");
    locked = false;

    assert.equal((await competing.read()).subject, "previous");
    assert.equal(await competing.cancel(pending), true);
    assert.equal(await competing.commit(pending, identity("stale")), false);
    assert.equal((await competing.read()).subject, "previous");
  } finally {
    if (locked) owner.exec("ROLLBACK");
    contender?.close();
    owner?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function loadOAuthFixtureModules() {
  // Node's strip-types loader requires explicit extensions; keep Metro's imports untouched.
  const urls = new Map();
  for (const name of ["chatgpt-oauth-attempt", "chatgpt-oauth-exchange-request", "chatgpt-oauth-identity", "chatgpt-oauth-finish"]) {
    const source = readFileSync(new URL("../../context/language-model/" + name + ".ts", import.meta.url), "utf8");
    const js = stripTypeScriptTypes(source).replace(/from "\.\/(chatgpt-oauth-[^"]+)"/g, (_, dependency) => {
      assert.ok(urls.has(dependency), "Unexpected fixture dependency");
      return 'from "' + urls.get(dependency) + '"';
    });
    urls.set(name, "data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  }
  return urls;
}

test("verified callback reaches the ledger, but denied or superseded attempts do not publish", async t => {
  const urls = loadOAuthFixtureModules();
  const { createChatGptOAuthAttempt } = await import(urls.get("chatgpt-oauth-attempt"));
  const { finishChatGptPlanIdentity } = await import(urls.get("chatgpt-oauth-finish"));
  const { main } = await fixture(t);
  let seed = 0;
  const attempt = createChatGptOAuthAttempt({
    random32: () => new Uint8Array(32).fill(++seed),
    sha256: async () => new Uint8Array(32).fill(5),
  }, () => 0);
  let requests = 0;
  async function stage(subject, denied = false) {
    const revision = await main.begin();
    const browser = await attempt.begin(1455, { kind: "register" });
    const callback = browser.redirectUri + "?" + new URLSearchParams(denied
      ? { state: browser.state, error: "access_denied" }
      : { state: browser.state, code: "synthetic", client_id: "oaiapp_fixture" });
    let candidate;
    const finish = () => finishChatGptPlanIdentity(attempt, callback, new AbortController().signal, {
      nowSeconds: () => 100,
      async request() {
        requests++;
        return new Response(JSON.stringify({
          scope: "openid chatgpt.tokens.use.direct resource.invoke", id_token: "fixture",
        }), { headers: { "content-type": "application/json" } });
      },
      verifySignature: async () => ({ iss: "https://auth.openai.com", aud: "oaiapp_fixture",
        exp: 121, nonce: browser.nonce, sub: subject }),
      commitIdentity(value) { candidate = value; return undefined; },
    });
    return { finish, revision, candidate: () => candidate };
  }

  const a = await stage("A");
  assert.equal(await a.finish(), "verified");
  assert.equal(await main.read(), null);
  const b = await stage("B");
  assert.equal(await b.finish(), "verified");
  assert.equal(await main.commit(b.revision, b.candidate()), true);
  assert.equal(await main.commit(a.revision, a.candidate()), false);
  await assert.rejects(b.finish(), /No active OAuth attempt/);
  const rejected = await stage("denied", true);
  assert.equal(await rejected.finish(), "denied");
  assert.equal(rejected.candidate(), undefined);
  assert.equal(await main.cancel(rejected.revision), true);
  assert.equal(requests, 2);
  assert.equal((await main.read()).subject, "B");
});

test("a local HTTP return consumes only the matching sign-in attempt", { timeout: 5000 }, async () => {
  const { createChatGptOAuthAttempt } = await import(loadOAuthFixtureModules().get("chatgpt-oauth-attempt"));
  let seed = 0;
  const attempt = createChatGptOAuthAttempt({
    random32: () => new Uint8Array(32).fill(++seed),
    sha256: async () => new Uint8Array(32).fill(5),
  }, () => 0);
  let authority;
  let accepted = 0;
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "GET" || request.headers.host !== authority ||
        !request.url?.startsWith("/auth/callback?")) {
      response.writeHead(400).end("Not accepted");
      return;
    }
    try {
      // Only a fixed origin is used, and callback data is never reflected.
      attempt.complete("http://" + authority + request.url);
      accepted++;
      response.writeHead(200).end("Return received");
    } catch {
      response.writeHead(400).end("Not accepted");
    }
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  try {
    await ready;
    const address = server.address();
    assert.equal(address.address, "127.0.0.1");
    authority = "127.0.0.1:" + address.port;
    const started = await attempt.begin(address.port, { kind: "register" });
    const suffix = "&code=fixture-code&client_id=oaiapp_fixture";
    const good = started.redirectUri + "?state=" + started.state + suffix;
    const visit = async url => {
      const result = await fetch(url, { signal: AbortSignal.timeout(1000), redirect: "error" });
      return { status: result.status, cache: result.headers.get("cache-control"), page: await result.text() };
    };
    assert.equal((await visit(started.redirectUri + "?state=incorrect" + suffix)).status, 400);
    assert.deepEqual(await visit(good), { status: 200, cache: "no-store", page: "Return received" });
    assert.equal((await visit(good)).status, 400);
    assert.equal(accepted, 1);
  } finally {
    const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
});
