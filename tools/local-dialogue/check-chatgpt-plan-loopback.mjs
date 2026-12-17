import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { randomUUID, webcrypto } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Load the same extensionless TypeScript imports used by Metro, only for this fixture.
const root = new URL("../../context/language-model/", import.meta.url).href;
const qaRoot = new URL(".", import.meta.url).href;
const expoFixtureFetch = Symbol.for("dualmind.ci.expo.fixture.fetch");
const mockExpoFetch = "data:text/javascript," + encodeURIComponent(
  'export function fetch(...args) {return globalThis[Symbol.for("dualmind.ci.expo.fixture.fetch")](...args);}',
);
const fieldMocksKey = Symbol.for("dualmind.ci.field.mocks");
const fieldMocksModule = source => "data:text/javascript," + encodeURIComponent(
  'const mock = () => globalThis[Symbol.for("dualmind.ci.field.mocks")];' + source);
const fieldMocks = new Map([
  ["react-native", 'export const Platform = { get OS() { return mock().os; } };'],
  ["expo-application", 'export const applicationId = "com.danemadsen.maid.qa";'],
  ["expo-crypto", 'export const randomUUID = () => mock().random();'],
  ["./expo-chatgpt-plan-rsa-qa", 'export const verifyExpoLocalRs256 = () => { throw Error("Unexpected native call"); };'],
  ["./expo-rsa-catalog-flow-qa", 'export const checkLocalRsaCatalogFlow = (...args) => mock().catalog(...args);'],
  ["./expo-rsa-consent-qa", 'export const checkLocalConsentPreflight = (...args) => mock().preflight(...args);'],
]);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === new URL("expo-field-rsa-catalog-qa.ts", qaRoot).href && fieldMocks.has(specifier)) {
      return next(fieldMocksModule(fieldMocks.get(specifier)), context);
    }
    if (context.parentURL?.startsWith(root) && /^\.\/[a-z-]+$/.test(specifier)) {
      return next(specifier + ".ts", context);
    }
    if (context.parentURL?.startsWith(qaRoot)) {
      if (specifier === "expo/fetch") return next(mockExpoFetch, context);
      if (/^(?:\.\/expo-rsa-catalog-public-fixture|\.\/expo-chatgpt-plan-text-qa|\.\.\/\.\.\/context\/language-model\/chatgpt-(?:plan-catalog-session|oauth-attempt|oauth-bound-attempt|consent-preparation|foreground-consent)|\.\.\/\.\.\/context\/language-model\/chatgpt-plan-text-turn)$/.test(specifier)) {
        return next(specifier + ".ts", context);
      }
    }
    return next(specifier, context);
  },
});
const { exchangeChatGptPlanTextTurn } = await import("../../context/language-model/chatgpt-plan-text-turn.ts");
const { checkExpoLocalTextContinuity } = await import("./expo-chatgpt-plan-continuity-qa.ts");
const { parseChatGptPlanModelCatalog } = await import("../../context/language-model/chatgpt-plan-model-catalog.ts");
const { buildChatGptPlanRequestBody } = await import("../../context/language-model/chatgpt-plan-request-body.ts");
const { createChatGptPlanModelCatalogLoader } =
  await import("../../context/language-model/chatgpt-plan-model-catalog-loader.ts");
const { createChatGptPlanCatalogSession } = await import("../../context/language-model/chatgpt-plan-catalog-session.ts");
const { prepareBoundChatGptPlanAttempt } = await import("../../context/language-model/chatgpt-oauth-bound-attempt.ts");
const { createChatGptOAuthAttempt } = await import("../../context/language-model/chatgpt-oauth-attempt.ts");
const { createChatGptPlanModelTransport } = await import("../../context/language-model/chatgpt-plan-model-transport.ts");
const { createChatGptIdSignatureVerifier } = await import("../../context/language-model/chatgpt-id-signature.ts");
const { checkLocalRsaCatalogFlow } = await import("./expo-rsa-catalog-flow-qa.ts");
const { checkLocalBoundOAuthCancellation } = await import("./expo-rsa-cancel-qa.ts");
const { checkLocalConsentPreflight } = await import("./expo-rsa-consent-qa.ts");
const { checkExpoFieldRsaCatalog } = await import("./expo-field-rsa-catalog-qa.ts");
const { createForegroundChatGptConsent } = await import("../../context/language-model/chatgpt-foreground-consent.ts");
hooks.deregister();

const event = value => "data: " + JSON.stringify(value) + "\n\n";
const turnFrames = (text, id) => ({
  delta: event({ type: "response.output_text.delta", sequence_number: 1, item_id: id,
    output_index: 0, content_index: 0, delta: text }),
  completed: event({ type: "response.completed", sequence_number: 2, response: {
    status: "completed", output: [{ type: "message", status: "completed", role: "assistant", id,
      content: [{ type: "output_text", text }] }],
  } }),
});

test("bounded ChatGPT text: linked loopback POSTs, policy refusal, EOF and peer close", { timeout: 8000 }, async () => {
  const marker = randomUUID();
  const firstText = "Локальный тест 🌿 " + marker;
  const followupText = "Повтор маркера: " + marker;
  const userFollowup = { role: "user", content: "Повтори маркер из предыдущего ответа" };
  const { delta, completed } = turnFrames(firstText, "msg_local");
  let markStarted, markClosed;
  const started = new Promise(resolve => { markStarted = resolve; });
  const closed = new Promise(resolve => { markClosed = resolve; });
  const requests = [];
  let rejectedHistory = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.headers["content-type"] !== "application/json" ||
        req.headers.authorization || req.headers.cookie) return res.writeHead(400).end();
    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 128 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      requests.push({ path: req.url, body });
    } catch {
      return res.writeHead(400).end();
    }
    if (req.url === "/followup") {
      const previous = Array.isArray(body?.input) ? body.input.at(-2) : undefined;
      if (previous?.role !== "assistant" || previous.content !== firstText ||
          Object.hasOwn(body, "previous_response_id")) {
        rejectedHistory++;
        return res.writeHead(422).end();
      }
      const frames = turnFrames(followupText, "msg_followup");
      res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
      res.write(frames.delta);
      return res.end(frames.completed);
    }
    res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    if (req.url === "/complete") { res.write(delta); return res.end(completed); }
    if (req.url === "/eof") return res.end(delta);
    if (req.url === "/cancel") {
      res.once("close", () => markClosed(!res.writableEnded && req.socket.destroyed));
      res.write(delta, () => markStarted());
      return;
    }
    res.end();
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  try {
    await listening;
    const origin = "http://127.0.0.1:" + server.address().port;
    const request = {
      model: "fixture-model",
      grantedScopes: ["chatgpt.tokens.use.direct"],
      requireServerOutputCap: false,
      messages: [
        { role: "user", content: "Локальный вопрос" },
        { role: "assistant", content: "Ответ из тестовой истории" },
        { role: "user", content: "Продолжи 🌿" },
      ],
      previous_response_id: "must-not-send",
    };
    const active = new AbortController().signal;
    let opened = 0;
    const run = (path, signal, input = request) =>
      exchangeChatGptPlanTextTurn(input, (body, innerSignal) => {
        opened++;
        assert.ok(innerSignal instanceof AbortSignal);
        return fetch(origin + path, {
          method: "POST", headers: { "content-type": "application/json" },
          signal: innerSignal, redirect: "error", body,
        });
      }, signal);
    await assert.rejects(run("/complete", active, { ...request, grantedScopes: [] }),
      { message: "ChatGPT plan scope unavailable" });
    await assert.rejects(run("/complete", active, { ...request, requireServerOutputCap: true }),
      { message: "ChatGPT plan does not enforce a server output cap" });
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(run("/complete", preAborted.signal), { message: "ChatGPT text request cancelled" });
    assert.equal(opened, 0, "policy refusal and prior cancellation must not call fetch");

    let failedSends = 0;
    await assert.rejects(exchangeChatGptPlanTextTurn(request, () => {
      failedSends++;
      throw new Error("fixture-private-detail");
    }, active), { message: "ChatGPT text response unavailable" });
    assert.equal(failedSends, 1, "transport exceptions must not trigger resends");

    const firstAnswer = await run("/complete", active);
    assert.equal(firstAnswer, firstText);
    assert.deepEqual(requests, [{ path: "/complete",
      body: { model: request.model, store: false, stream: true, input: request.messages },
    }]);
    const messages = [...request.messages, { role: "assistant", content: firstAnswer }, userFollowup];
    assert.equal(await run("/followup", active, { ...request, messages }), followupText);
    assert.deepEqual(requests[1], { path: "/followup",
      body: { model: request.model, store: false, stream: true, input: [
        ...request.messages, { role: "assistant", content: firstText }, userFollowup,
      ] },
    });
    // The test server will not complete the second turn when history loses the actual first result.
    await assert.rejects(run("/followup", active, { ...request,
      messages: [...request.messages, userFollowup],
    }), { message: "ChatGPT text response unavailable" });
    assert.equal(rejectedHistory, 1, "fixture must reject missing history");
    await assert.rejects(run("/eof", active),
      { message: "ChatGPT text response unavailable" });
    const abort = new AbortController();
    const response = run("/cancel", abort.signal);
    // Attach the rejection observer before triggering abort.
    const rejected = assert.rejects(response, { message: "ChatGPT text request cancelled" });
    await started;
    abort.abort();
    await rejected;
    const observed = await Promise.race([closed, new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 2000);
      timer.unref();
    })]);
    assert.equal(observed, true, "peer must close while response is still open");
    assert.deepEqual(requests.map(({ path }) => path), ["/complete", "/followup", "/followup", "/eof", "/cancel"]);
    assert.equal(opened, requests.length, "each POST must open transport exactly once");
  } finally {
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
});

test("cancelled text turn discards a late body while a new turn completes", { timeout: 5000 }, async () => {
  const request = {
    model: "fixture-model",
    grantedScopes: ["chatgpt.tokens.use.direct"],
    requireServerOutputCap: false,
    messages: [{ role: "user", content: "Локальный вопрос" }],
  };
  const cancel = new AbortController();
  const frames = turnFrames("Новый ответ", "msg_fresh");
  let releaseLate, markCancelled;
  const waiting = new Promise(resolve => { releaseLate = resolve; });
  const cancelledBody = new Promise(resolve => { markCancelled = resolve; });
  let firstSignal;
  let opens = 0;
  let bodyCancels = 0;
  const late = new Response(new ReadableStream({
    cancel() { bodyCancels++; markCancelled(); },
  }), { headers: { "content-type": "text/event-stream" } });
  // This transport deliberately ignores abort and does not resolve until after the next turn.
  const first = exchangeChatGptPlanTextTurn(request, (_body, signal) => {
    firstSignal = signal;
    opens++;
    return waiting;
  }, cancel.signal);
  const rejected = assert.rejects(first, { message: "ChatGPT text request cancelled" });
  // Observe rejection even if another assertion below fails first.
  void rejected.catch(() => undefined);
  const within = async (operation, label) => {
    let timer;
    try {
      return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), 1000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    assert.equal(opens, 1);
    cancel.abort();
    await within(rejected, "abort waited for a transport that ignores its signal");
    assert.equal(firstSignal.aborted, true);
    assert.equal(bodyCancels, 0, "there is no response to release yet");

    const next = await exchangeChatGptPlanTextTurn(request, async (_body, signal) => {
      opens++;
      assert.notEqual(signal, firstSignal);
      assert.equal(signal.aborted, false);
      return new Response(frames.delta + frames.completed, { headers: { "content-type": "text/event-stream" } });
    }, new AbortController().signal);
    assert.equal(next, "Новый ответ");

    releaseLate(late);
    await within(cancelledBody, "the discarded response body was not cancelled");
    assert.equal(bodyCancels, 1);
    assert.equal(late.bodyUsed, true);
    assert.equal(opens, 2, "cancellation must not resubmit either turn");
  } finally {
    cancel.abort();
    releaseLate(late);
  }
});

test("text runtime rejects permissive or missing UTF-8 codecs before send", async () => {
  const request = {
    model: "fixture-model",
    grantedScopes: ["chatgpt.tokens.use.direct"],
    requireServerOutputCap: false,
    messages: [{ role: "user", content: "Я🌿" }],
  };
  const signal = new AbortController().signal;
  const OriginalDecoder = globalThis.TextDecoder;
  const OriginalEncoder = globalThis.TextEncoder;
  let opens = 0;
  const send = async () => {
    opens++;
    const frames = turnFrames("Я🌿", "msg_encoding");
    const bytes = new TextEncoder().encode(frames.delta + frames.completed);
    const body = new ReadableStream({
      start(controller) { controller.enqueue(bytes); controller.close(); },
    });
    return { ok: true, status: 200, headers: { get: () => "text/event-stream" }, body };
  };
  const reject = () => assert.rejects(exchangeChatGptPlanTextTurn(request, send, signal),
    { message: "ChatGPT text runtime unavailable" });
  try {
    globalThis.TextDecoder = class extends OriginalDecoder {
      constructor(label, options) { super(label, { ...options, fatal: false }); }
    };
    await reject();
    globalThis.TextDecoder = class extends OriginalDecoder {
      decode(bytes) {
        if (bytes[0] === 0xe2 && bytes.byteLength === 2) return "\ufffd";
        return super.decode(bytes);
      }
    };
    await reject();
    globalThis.TextDecoder = undefined;
    await reject();
    globalThis.TextDecoder = OriginalDecoder;
    globalThis.TextEncoder = undefined;
    await reject();
    assert.equal(opens, 0);
  } finally {
    globalThis.TextDecoder = OriginalDecoder;
    globalThis.TextEncoder = OriginalEncoder;
  }
  assert.equal(await exchangeChatGptPlanTextTurn(request, send, signal), "Я🌿");
  assert.equal(opens, 1);
});

test("Expo continuity client carries the live Python fixture's first response", { timeout: 8000 }, async () => {
  const script = [
    "from chatgpt_plan_expo_probe import ContinuityProbeServer, CiContinuityTextProbeHandler",
    "with ContinuityProbeServer(('127.0.0.1', 0), lifetime=5, handler=CiContinuityTextProbeHandler) as server:",
    "    print(server.server_address[1], flush=True)",
    "    server.run()",
  ].join("\n");
  const child = spawn("python3", ["-B", "-c", script], {
    cwd: new URL(".", import.meta.url), stdio: ["ignore", "pipe", "ignore"],
  });
  const done = once(child, "close");
  void done.catch(() => undefined);
  const lines = createInterface({ input: child.stdout });
  const observed = [];
  lines.on("line", line => observed.push(line));
  const requests = [];
  try {
    const port = await Promise.race([
      once(lines, "line").then(([line]) => line),
      done.then(() => { throw new Error("Python continuity fixture exited before binding"); }),
    ]);
    assert.match(port, /^[1-9][0-9]{0,4}$/);
    const origin = "http://127.0.0.1:" + port;
    const ready = await fetch(origin + "/ci-ready", { redirect: "error", credentials: "omit" });
    assert.equal(ready.status, 204);
    globalThis[expoFixtureFetch] = (url, init) => {
      assert.equal(url, "http://127.0.0.1:18766/completed");
      assert.equal(init.method, "POST");
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.deepEqual(init.headers, { "content-type": "application/json" });
      requests.push(JSON.parse(init.body));
      return fetch(origin + "/completed", init);
    };
    await checkExpoLocalTextContinuity(new AbortController().signal);
    assert.deepEqual(await done, [0, null]);
    assert.deepEqual(requests.map(request => request.input.map(message => message.role)), [
      ["user"], ["user", "assistant", "user"],
    ]);
    assert.deepEqual(observed.slice(1), [
      "local-text: ci-ready", "local-text: request-seen", "local-text: turn-1-accepted",
      "local-text: completed-frame-sent", "local-text: request-seen", "local-text: turn-2-accepted",
      "local-text: completed-frame-sent",
    ]);
  } finally {
    delete globalThis[expoFixtureFetch];
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done.catch(() => undefined);
    lines.close();
  }
});

test("Expo continuity refuses bad first reply or prior abort without a follow-up", async () => {
  let opened = 0;
  let frames;
  globalThis[expoFixtureFetch] = async () => {
    opened++;
    return new Response(frames.delta + frames.completed, { headers: { "content-type": "text/event-stream" } });
  };
  try {
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(checkExpoLocalTextContinuity(abort.signal), { message: "ChatGPT text request cancelled" });
    assert.equal(opened, 0);
    for (const first of ["Локальный ответ 🌿 fixed", "Локальный ответ 🌿 " + "a".repeat(24) + "\n"]) {
      frames = turnFrames(first, "msg_bad_nonce");
      await assert.rejects(checkExpoLocalTextContinuity(new AbortController().signal),
        { message: "Unexpected local continuity response" });
    }
    assert.equal(opened, 2, "one request for each malformed first answer, no follow-up");
  } finally {
    delete globalThis[expoFixtureFetch];
  }
});

test("Expo continuity does not start the second request when cancellation arrives with the first reply", { timeout: 2000 }, async () => {
  const operation = new AbortController();
  const frames = turnFrames("Локальный ответ 🌿 " + "9".repeat(24), "msg_early_cancel");
  let opened = 0;
  globalThis[expoFixtureFetch] = async () => {
    opened++;
    let read = 0;
    return {
      ok: true, status: 200, headers: new Headers({ "content-type": "text/event-stream" }),
      body: { getReader: () => ({
        async read() {
          if (read++ === 0) return { done: false, value: new TextEncoder().encode(frames.delta + frames.completed) };
          operation.abort();
          return { done: true };
        },
        async cancel() {},
        releaseLock() {},
      }) },
    };
  };
  try {
    await assert.rejects(checkExpoLocalTextContinuity(operation.signal), { message: "ChatGPT text request cancelled" });
    assert.equal(opened, 1);
  } finally {
    delete globalThis[expoFixtureFetch];
  }
});


test("SIWC model catalog keeps only listed choices in account order and uses their slug", () => {
  const listed = parseChatGptPlanModelCatalog({ models: [
    { slug: "fixture:second", display_name: "Модель Б", visibility: "list", extra: "omit" },
    { slug: "fixture:hidden", display_name: "Hidden", visibility: "hidden" },
    { slug: "fixture:first", display_name: "Модель А", visibility: "list" },
  ] });
  assert.deepEqual(listed, [
    { slug: "fixture:second", displayName: "Модель Б" },
    { slug: "fixture:first", displayName: "Модель А" },
  ]);
  assert.deepEqual(parseChatGptPlanModelCatalog({ models: [{ visibility: "hidden" }] }), []);
  const body = buildChatGptPlanRequestBody({
    model: listed[0].slug,
    grantedScopes: ["chatgpt.tokens.use.direct"],
    messages: [{ role: "user", content: "fixture" }],
    requireServerOutputCap: false,
  });
  assert.equal(JSON.parse(body).model, "fixture:second");
});

test("SIWC model catalog rejects malformed, ambiguous or oversized choices without fallback", () => {
  const valid = { slug: "fixture:good", display_name: "Fixture", visibility: "list" };
  const failed = { message: "ChatGPT model catalog unavailable" };
  for (const value of [
    null, { data: [valid] }, { models: [null] }, { models: [{}] },
    { models: Array(257).fill({ visibility: "hidden" }) },
    { models: [valid, { ...valid, display_name: "Duplicate" }] },
    { models: [{ ...valid, slug: "not / a slug" }] },
    { models: [{ ...valid, slug: "a".repeat(129) }] },
    { models: [{ ...valid, display_name: "   " }] },
    { models: [{ ...valid, display_name: "line\nfeed" }] },
    { models: [{ ...valid, display_name: "control\u202e" }] },
  ]) assert.throws(() => parseChatGptPlanModelCatalog(value), failed);
});

test("SIWC catalog loads only bounded UTF-8 JSON over an injected loopback transport", { timeout: 5000 }, async () => {
  const valid = { models: [{ slug: "fixture:current", display_name: "Текущая 🌿", visibility: "list" }] };
  const expected = [{ slug: "fixture:current", displayName: "Текущая 🌿" }];
  const server = createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, undefined);
    const type = req.url === "/wrong-mime" ? "text/event-stream" : "application/json; charset=utf-8";
    res.writeHead(200, { "content-type": type, connection: "close" });
    if (req.url === "/oversize") return res.end(JSON.stringify({ pad: "x".repeat(65_536), ...valid }));
    if (req.url === "/bad-utf8") return res.end(Buffer.from([0x7b, 0x22, 0xc0, 0xaf, 0x22, 0x7d]));
    if (req.url === "/invalid-json") return res.end("{");
    res.end(JSON.stringify(valid));
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  try {
    await listening;
    const origin = "http://127.0.0.1:" + server.address().port;
    const loader = createChatGptPlanModelCatalogLoader();
    const load = path => loader.load(signal => fetch(origin + path, { signal, redirect: "error", credentials: "omit" }));
    assert.deepEqual(await load("/valid"), expected);
    for (const bad of ["/wrong-mime", "/oversize", "/bad-utf8", "/invalid-json"]) {
      await assert.rejects(load(bad), { message: "ChatGPT model catalog unavailable" });
    }
  } finally {
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
});

test("SIWC catalog cancels an old account and discards a late body without affecting the next load", { timeout: 5000 }, async () => {
  const loader = createChatGptPlanModelCatalogLoader();
  let deliver, markDisposed, oldSignal;
  const late = new Promise(resolve => { deliver = resolve; });
  const bodyDisposed = new Promise(resolve => { markDisposed = resolve; });
  const old = loader.load(signal => { oldSignal = signal; return late; });
  const expectedCancel = assert.rejects(old, { message: "ChatGPT model catalog cancelled" });
  void expectedCancel.catch(() => undefined);
  try {
    loader.invalidate();
    await expectedCancel;
    assert.equal(oldSignal.aborted, true);
    const valid = { models: [{ slug: "fixture:new", display_name: "New", visibility: "list" }] };
    const next = await loader.load(async signal => {
      assert.equal(signal.aborted, false);
      return new Response(JSON.stringify(valid), { headers: { "content-type": "application/json" } });
    });
    assert.deepEqual(next, [{ slug: "fixture:new", displayName: "New" }]);
    deliver(new Response(new ReadableStream({ cancel: markDisposed }), {
      headers: { "content-type": "application/json" },
    }));
    await bodyDisposed;
  } finally {
    deliver(new Response(null));
  }
  const abort = new AbortController();
  abort.abort();
  let opened = false;
  await assert.rejects(loader.load(() => { opened = true; }, abort.signal),
    { message: "ChatGPT model catalog cancelled" });
  assert.equal(opened, false);
});

test("SIWC catalog will not open a stale transport after a synchronous abort listener starts a newer load", async () => {
  const loader = createChatGptPlanModelCatalogLoader();
  const valid = { models: [{ slug: "fixture:latest", display_name: "Latest", visibility: "list" }] };
  let newest;
  const old = loader.load(signal => {
    signal.addEventListener("abort", () => {
      newest = loader.load(async () => new Response(JSON.stringify(valid), {
        headers: { "content-type": "application/json" },
      }));
    }, { once: true });
    return new Promise(() => {});
  });
  const expectedCancel = assert.rejects(old, { message: "ChatGPT model catalog cancelled" });
  void expectedCancel.catch(() => undefined);
  let opened = false;
  await assert.rejects(loader.load(() => { opened = true; }),
    { message: "ChatGPT model catalog cancelled" });
  await expectedCancel;
  assert.equal(opened, false);
  assert.deepEqual(await newest, [{ slug: "fixture:latest", displayName: "Latest" }]);
});

async function makePlanSessionFixture({
  subject = "fixture-user", clientId = "fixture-client", scopes = "chatgpt.tokens.use.direct resource.invoke",
  issuer = "https://auth.openai.com", deny = false, signature,
  tokenFields, tokenUrl, nowSeconds = () => 100,
} = {}) {
  let issued = 0;
  const attempt = createChatGptOAuthAttempt({
    random32: () => new Uint8Array(32).fill(++issued),
    sha256: async () => new Uint8Array(32).fill(7),
  }, () => 10_000);
  const started = await attempt.begin(1455, { kind: "register" });
  const result = deny ? { error: "access_denied" } : { code: "fixture-code", client_id: clientId };
  const callback = started.redirectUri + "?" + new URLSearchParams({ state: started.state, ...result });
  const claims = { iss: issuer, aud: clientId, sub: subject, nonce: started.nonce, exp: 140 };
  let opens = 0;
  const adapters = {
    nowSeconds,
    request: async () => {
      opens++;
      const response = new Response(JSON.stringify({ scope: scopes, id_token: "fixture-signed-id", ...tokenFields }), {
        headers: { "content-type": "application/json" },
      });
      if (tokenUrl) Object.defineProperty(response, "url", { value: tokenUrl });
      return response;
    },
    verifySignature: token => {
      assert.equal(token, "fixture-signed-id");
      return signature ? signature(claims) : Promise.resolve(claims);
    },
  };
  return { attempt, callback, adapters, claims, get opens() { return opens; } };
}

function catalogResponse(suffix) {
  return new Response(JSON.stringify({
    models: [{ slug: "fixture:" + suffix, display_name: suffix, visibility: "list" }],
  }), { headers: { "content-type": "application/json" } });
}

test("SIWC catalog session refuses missing consent, scope or verified identity before opening catalog", async () => {
  const session = createChatGptPlanCatalogSession();
  const controller = new AbortController();
  const refuse = () => assert.rejects(session.loadCatalog(() => { throw new Error("must not open"); }),
    { message: "ChatGPT plan session unavailable" });
  await refuse();
  const noConsent = await makePlanSessionFixture();
  await assert.rejects(session.finishSignIn(noConsent.attempt, noConsent.callback,
    { approved: false, signal: controller.signal }, noConsent.adapters),
    { message: "ChatGPT plan consent unavailable" });
  assert.equal(noConsent.opens, 0);
  for (const fixture of [
    await makePlanSessionFixture({ issuer: "https://fixture.invalid" }),
    await makePlanSessionFixture({ scopes: "resource.invoke" }),
  ]) {
    await assert.rejects(session.finishSignIn(fixture.attempt, fixture.callback,
      { approved: true, signal: controller.signal }, fixture.adapters));
    assert.equal(fixture.opens, 1);
    await refuse();
  }
  const denied = await makePlanSessionFixture({ deny: true });
  assert.equal(await session.finishSignIn(denied.attempt, denied.callback,
    { approved: true, signal: controller.signal }, denied.adapters), "denied");
  assert.equal(denied.opens, 0);
  await refuse();
});

test("SIWC catalog session gives only the current verified account to the transport", async () => {
  const session = createChatGptPlanCatalogSession();
  const firstConsent = new AbortController();
  const secondConsent = new AbortController();
  const first = await makePlanSessionFixture({ subject: "first" });
  const second = await makePlanSessionFixture({ subject: "second" });
  const signin = (f, signal) =>
    session.finishSignIn(f.attempt, f.callback, { approved: true, signal }, f.adapters);
  assert.equal(await signin(first, firstConsent.signal), "verified");
  let oldSignal;
  const old = session.loadCatalog((identity, signal) => {
    assert.equal(identity.subject, "first");
    oldSignal = signal;
    return new Promise(() => {});
  });
  const oldRejected = assert.rejects(old, { message: "ChatGPT model catalog cancelled" });
  void oldRejected.catch(() => undefined);
  assert.equal(await signin(second, secondConsent.signal), "verified");
  await oldRejected;
  assert.equal(oldSignal.aborted, true);
  firstConsent.abort(); // Must not close the verified replacement session.
  assert.deepEqual(await session.loadCatalog(async identity => {
    assert.equal(identity.subject, "second");
    return catalogResponse(identity.subject);
  }), [{ slug: "fixture:second", displayName: "second" }]);
  secondConsent.abort();
  await assert.rejects(session.loadCatalog(() => { throw new Error("must not open"); }),
    { message: "ChatGPT plan session unavailable" });
});

test("SIWC revocation during verification cannot publish the identity later", async () => {
  const session = createChatGptPlanCatalogSession();
  const consent = new AbortController();
  let deliver, markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const f = await makePlanSessionFixture({
    signature(claims) {
      markStarted();
      return new Promise(resolve => { deliver = () => resolve(claims); });
    },
  });
  const signIn = session.finishSignIn(f.attempt, f.callback,
    { approved: true, signal: consent.signal }, f.adapters);
  const rejected = assert.rejects(signIn, { message: "ChatGPT sign-in canceled" });
  void rejected.catch(() => undefined);
  await started;
  consent.abort();
  await rejected;
  deliver();
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(session.loadCatalog(() => { throw new Error("must not open"); }),
    { message: "ChatGPT plan session unavailable" });
});

const modelEndpoint = "https://api.openai.com/v1/models";
const modelAccount = { issuer: "https://auth.openai.com", clientId: "fixture-client", subject: "fixture-user" };
const fixtureCredential = {
  identity: modelAccount, expiresAtSeconds: 120,
  scopes: ["chatgpt.tokens.use.direct", "resource.invoke"], accessToken: "fixture.access-token",
};

test("SIWC model transport uses only the pinned catalog and a matching current credential", async () => {
  const session = createChatGptPlanCatalogSession();
  const consent = new AbortController();
  const fixture = await makePlanSessionFixture();
  assert.equal(await session.finishSignIn(fixture.attempt, fixture.callback,
    { approved: true, signal: consent.signal }, fixture.adapters), "verified");
  let sent = 0;
  const transport = createChatGptPlanModelTransport({
    nowSeconds: () => 100,
    readVerifiedCredential: async identity => {
      assert.deepEqual(identity, modelAccount);
      return fixtureCredential;
    },
    request: async (url, init) => {
      sent++;
      assert.equal(url, modelEndpoint);
      assert.equal(init.method, "GET");
      assert.deepEqual(init.headers, { Accept: "application/json", Authorization: "Bearer fixture.access-token" });
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      assert.equal(init.signal.aborted, false);
      const local = catalogResponse("linked");
      return { ok: local.ok, status: local.status, headers: local.headers, body: local.body,
        url: modelEndpoint, redirected: false };
    },
  });
  assert.deepEqual(await session.loadCatalog(transport), [{ slug: "fixture:linked", displayName: "linked" }]);
  assert.equal(sent, 1);
});

test("SIWC model transport refuses wrong, expired or malformed credentials before opening", async () => {
  let opened = 0;
  for (const credential of [
    null,
    { ...fixtureCredential, identity: { ...modelAccount, subject: "another" } },
    { ...fixtureCredential, identity: { ...modelAccount, clientId: "another" } },
    { ...fixtureCredential, expiresAtSeconds: 100 },
    { ...fixtureCredential, accessToken: "fixture.access-token\n" },
    { ...fixtureCredential, accessToken: "fixture.access-token\r\nAuthorization: other" },
    { ...fixtureCredential, scopes: ["resource.invoke"] },
  ]) {
    const transport = createChatGptPlanModelTransport({
      nowSeconds: () => 100, readVerifiedCredential: async () => credential,
      request: async () => { opened++; },
    });
    await assert.rejects(transport(modelAccount, new AbortController().signal), {
      message: "ChatGPT model transport unavailable",
    });
  }
  assert.equal(opened, 0);
});

test("SIWC model transport never sends when cancelled during credential lookup", async () => {
  let deliver;
  let opens = 0;
  const operation = new AbortController();
  const transport = createChatGptPlanModelTransport({
    nowSeconds: () => 100, readVerifiedCredential: () => new Promise(resolve => { deliver = resolve; }),
    request: async () => { opens++; },
  });
  const result = transport(modelAccount, operation.signal);
  const cancelled = assert.rejects(result, { message: "ChatGPT model transport cancelled" });
  operation.abort();
  deliver(fixtureCredential);
  await cancelled;
  await assert.rejects(transport(modelAccount, operation.signal), { message: "ChatGPT model transport cancelled" });
  assert.equal(opens, 0);
});

test("SIWC model transport does not pass redirected or foreign responses back to the catalog", async () => {
  for (const [url, redirected] of [[modelEndpoint, true], ["https://fixture.invalid/models", false]]) {
    let closed = 0;
    const transport = createChatGptPlanModelTransport({
      nowSeconds: () => 100, readVerifiedCredential: async () => fixtureCredential,
      request: async () => ({ url, redirected, ok: true, status: 200, headers: new Headers(),
        body: new ReadableStream({ cancel() { closed++; } }) }),
    });
    await assert.rejects(transport(modelAccount, new AbortController().signal), {
      message: "ChatGPT model transport unavailable",
    });
    assert.equal(closed, 1);
  }
});

const tokenEndpoint = "https://auth.openai.com/api/accounts/oauth/token";
const grantFields = { token_type: "Bearer", access_token: "fixture.grant", expires_in: 20 };

function grantSignIn(session, fixture, consent = new AbortController().signal) {
  return session.finishSignIn(fixture.attempt, fixture.callback, { approved: true, signal: consent },
    fixture.adapters, undefined, { capturePlanAccess: true });
}

function grantResponse(suffix = "grant") {
  const local = catalogResponse(suffix);
  return { ok: local.ok, status: local.status, headers: local.headers, body: local.body,
    url: modelEndpoint, redirected: false };
}

for (const cancellation of ["owner signal", "bound cancel", "new raw attempt"]) {
  test("accepted callback cancels its pending exchange on " + cancellation, { timeout: 2000 }, async () => {
    let calls = 0, closed = 0, discarded = 0;
    const owner = new AbortController();
    const consent = new AbortController(); // Intentionally independent of the UI attempt.
    const crypto = { random32: () => new Uint8Array(32).fill(++calls),
      sha256: async () => new Uint8Array(32).fill(7) };
    const session = createChatGptPlanCatalogSession();
    const raw = cancellation === "new raw attempt" ? createChatGptOAuthAttempt(crypto, () => 10_000) : null;
    const attempt = raw ?? await prepareBoundChatGptPlanAttempt({
      listener: { address: "127.0.0.1", port: 43210, close: () => { closed++; } },
      client: { kind: "register" },
      hostId: "urn:uuid:12345678-1234-4222-8333-123456789abc",
      signal: owner.signal, crypto, now: () => 10_000,
    });
    const query = raw ? await raw.begin(43210, { kind: "register" }) : (() => {
      const params = new URL(attempt.authorizationUrl).searchParams;
      return { redirectUri: params.get("redirect_uri"), state: params.get("state") };
    })();
    const callback = query.redirectUri + "?" + new URLSearchParams({
      state: query.state, code: "synthetic-code", client_id: "fixture-client",
    });
    let notify, finish, stopTest;
    const requestStarted = new Promise(resolve => { notify = resolve; });
    try {
      const exchange = session.finishSignIn(attempt, callback, { approved: true, signal: consent.signal }, {
        nowSeconds: () => 100,
        request: (_url, init) => new Promise(resolve => { finish = resolve; notify(init.signal); }),
        verifySignature: async () => assert.fail("cancelled attempt reached signature verification"),
      });
      const stopped = assert.rejects(exchange, /ChatGPT sign-in canceled/);
      const transport = await requestStarted;
      assert.equal(closed, raw ? 0 : 1);
      const deadline = new Promise((_, reject) => {
        stopTest = setTimeout(() => reject(new Error("attempt cancellation did not reach the exchange")), 500);
      });
      if (cancellation === "owner signal") owner.abort();
      else if (cancellation === "bound cancel") attempt.cancel();
      else await raw.begin(43211, { kind: "register" });
      await Promise.race([stopped, deadline]);
      assert.equal(transport.aborted, true);
      assert.equal(consent.signal.aborted, false);
      finish(new Response(new ReadableStream({ cancel() { discarded++; } }),
        { headers: { "content-type": "application/json" } }));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(discarded, 1);
      assert.equal(closed, raw ? 0 : 1);
      await assert.rejects(session.loadCatalog(async () => assert.fail("cancelled identity was committed")),
        /plan session unavailable/);
    } finally {
      clearTimeout(stopTest);
      consent.abort();
      attempt.cancel();
      session.revoke();
    }
  });
}

test("the Android-only entry fixture verifies an offline bound OAuth cancellation",
  { timeout: 2000 }, async () => {
    await checkLocalBoundOAuthCancellation(new AbortController().signal);
  });

test("the Android-only entry fixture requires explicit consent preparation and rejects stale storage",
  { timeout: 2000 }, async () => {
    await checkLocalConsentPreflight(new AbortController().signal);
  });

test("field runner gates the catalog on offline preflight completion",
  { timeout: 2000 }, async () => {
    const attempts = [];
    let release, reject;
    const mock = {
      os: "ios",
      random: () => { attempts.push("random"); return "12345678-1234-4222-8333-123456789abc"; },
      catalog: async (_verify, signal, marker) => {
        assert.equal(signal.aborted, false);
        assert.equal(marker, "12345678123442228333123456789abc");
        attempts.push("catalog");
      },
      preflight: signal => {
        assert.equal(signal.aborted, false);
        attempts.push("preflight");
        return new Promise((resolve, fail) => { release = resolve; reject = fail; });
      },
    };
    globalThis[fieldMocksKey] = mock;
    try {
      await assert.rejects(checkExpoFieldRsaCatalog(new AbortController().signal), /refused/);
      assert.deepEqual(attempts, []);
      mock.os = "android";
      const stopped = new AbortController();
      const alreadyAborted = new AbortController();
      alreadyAborted.abort();
      await assert.rejects(checkExpoFieldRsaCatalog(alreadyAborted.signal), /refused/);
      assert.deepEqual(attempts, []);
      const abandoned = checkExpoFieldRsaCatalog(stopped.signal);
      assert.deepEqual(attempts, ["preflight"]);
      stopped.abort();
      release();
      await assert.rejects(abandoned, /cancelled/);
      assert.deepEqual(attempts.splice(0), ["preflight"]);

      const broken = checkExpoFieldRsaCatalog(new AbortController().signal);
      reject(new Error("synthetic preflight failure"));
      await assert.rejects(broken, /preflight failure/);
      assert.deepEqual(attempts.splice(0), ["preflight"]);

      const fresh = checkExpoFieldRsaCatalog(new AbortController().signal);
      assert.deepEqual(attempts, ["preflight"]);
      release();
      await fresh;
      assert.deepEqual(attempts, ["preflight", "random", "catalog"]);
    } finally {
      delete globalThis[fieldMocksKey];
    }
  });

for (const stage of ["stalled token body", "stalled identity verification"]) {
  test("bound owner abort releases " + stage + " after headers", { timeout: 2000 }, async () => {
    let calls = 0, closed = 0, canceled = 0, released = 0;
    const owner = new AbortController();
    const consent = new AbortController();
    const session = createChatGptPlanCatalogSession();
    const attempt = await prepareBoundChatGptPlanAttempt({
      listener: { address: "127.0.0.1", port: 43210, close: () => { closed++; } },
      client: { kind: "register" },
      hostId: "urn:uuid:12345678-1234-4222-8333-123456789abc",
      signal: owner.signal,
      crypto: { random32: () => new Uint8Array(32).fill(++calls),
        sha256: async () => new Uint8Array(32).fill(7) },
      now: () => 10_000,
    });
    const params = new URL(attempt.authorizationUrl).searchParams;
    const callback = params.get("redirect_uri") + "?" + new URLSearchParams({
      state: params.get("state"), code: "synthetic-code", client_id: "fixture-client",
    });
    let notify, complete, watchdog, transport;
    const registered = new Promise(resolve => { notify = resolve; });
    const value = { scope: "chatgpt.tokens.use.direct resource.invoke", id_token: "mock-signed-id" };
    const pending = new Promise(resolve => { complete = resolve; });
    const valid = new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
    const custom = {
      ok: true, redirected: false, headers: valid.headers,
      body: { getReader: () => ({
        read() { notify(); return pending; },
        cancel() { canceled++; return new Promise(() => {}); },
        releaseLock() { released++; },
      }) },
    };
    try {
      const flow = session.finishSignIn(attempt, callback, { approved: true, signal: consent.signal }, {
        nowSeconds: () => 100,
        async request(_url, init) {
          transport = init.signal;
          return stage === "stalled token body" ? custom : valid;
        },
        async verifySignature() {
          assert.equal(stage, "stalled identity verification");
          notify();
          return pending;
        },
      });
      const stopped = assert.rejects(flow, stage === "stalled token body"
        ? /code exchange could not be verified/ : /ChatGPT sign-in canceled/);
      await registered;
      assert.equal(closed, 1);
      owner.abort();
      await Promise.race([stopped, new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error("abort did not release " + stage)), 500);
      })]);
      assert.equal(transport.aborted, true);
      assert.equal(consent.signal.aborted, false);
      if (stage === "stalled token body") {
        assert.equal(canceled, 1);
        assert.equal(released, 1);
        complete({ done: false, value: new TextEncoder().encode(JSON.stringify(value)) });
      } else {
        complete({ iss: "https://auth.openai.com", aud: "fixture-client", sub: "local-subject",
          nonce: params.get("nonce"), exp: 140 });
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(closed, 1);
      await assert.rejects(session.loadCatalog(async () => assert.fail("cancelled attempt published an identity")),
        /plan session unavailable/);
    } finally {
      clearTimeout(watchdog);
      complete({ done: true });
      consent.abort();
      attempt.cancel();
      session.revoke();
    }
  });
}

test("SIWC only uses an opt-in, verified in-memory grant and refuses it at expiry", async () => {
  let now = 100;
  const fixture = await makePlanSessionFixture({ tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now });
  const session = createChatGptPlanCatalogSession();
  let requests = 0;
  const request = async (url, init) => {
    requests++;
    assert.equal(url, modelEndpoint);
    assert.equal(init.headers.Authorization, "Bearer fixture.grant");
    return grantResponse();
  };
  await assert.rejects(session.loadAuthorizedCatalog(request), /plan access unavailable/);
  assert.equal(await grantSignIn(session, fixture), "verified");
  now = 119;
  assert.deepEqual(await session.loadAuthorizedCatalog(request), [{ slug: "fixture:grant", displayName: "grant" }]);
  now = 120;
  await assert.rejects(session.loadAuthorizedCatalog(request));
  assert.equal(requests, 1);
});

test("SIWC grants never reach catalog for wrong origin, scope, validity or failed identity", async () => {
  for (const options of [
    { tokenUrl: "https://fixture.invalid/token" },
    { scopes: "resource.invoke" },
    { tokenFields: { ...grantFields, token_type: "Basic" } },
    { tokenFields: { ...grantFields, access_token: "fixture.grant\n" } },
    { tokenFields: { ...grantFields, expires_in: "20" } },
    { tokenFields: { ...grantFields, expires_in: -1 } },
    { tokenFields: { ...grantFields, expires_in: Number.MAX_SAFE_INTEGER } },
    { signature: async () => { throw new Error("bad signature"); } },
    { signature: async claims => ({ ...claims, nonce: "another" }) },
  ]) {
    const f = await makePlanSessionFixture({ tokenUrl: tokenEndpoint, tokenFields: grantFields, ...options });
    const session = createChatGptPlanCatalogSession();
    await assert.rejects(grantSignIn(session, f));
    let requests = 0;
    await assert.rejects(session.loadAuthorizedCatalog(async () => { requests++; }), /plan access unavailable/);
    assert.equal(requests, 0);
  }
});

test("SIWC replacement and revocation cannot reuse the previous grant", async () => {
  const session = createChatGptPlanCatalogSession();
  const consent = new AbortController();
  const first = await makePlanSessionFixture({ tokenUrl: tokenEndpoint, tokenFields: grantFields });
  const second = await makePlanSessionFixture({ subject: "another", tokenUrl: tokenEndpoint,
    tokenFields: { ...grantFields, access_token: "fixture.replacement" } });
  assert.equal(await grantSignIn(session, first), "verified");
  const pendingRequest = session.loadAuthorizedCatalog(async () => {
    assert.fail("superseded grant must not send");
  });
  const pendingRejection = assert.rejects(pendingRequest);
  assert.equal(await grantSignIn(session, second, consent.signal), "verified");
  await pendingRejection;
  let requests = 0;
  const request = async (_url, init) => {
    requests++;
    assert.equal(init.headers.Authorization, "Bearer fixture.replacement");
    return grantResponse();
  };
  await session.loadAuthorizedCatalog(request);
  consent.abort();
  await assert.rejects(session.loadAuthorizedCatalog(request), /plan access unavailable/);
  assert.equal(requests, 1);
});

test("SIWC revocation during delayed identity verification never makes the grant available", async () => {
  const consent = new AbortController();
  let release, enter;
  const awaitingSignature = new Promise(resolve => { enter = resolve; });
  const fixture = await makePlanSessionFixture({ tokenUrl: tokenEndpoint, tokenFields: grantFields,
    signature: claims => new Promise(resolve => { release = () => resolve(claims); enter(); }),
  });
  const session = createChatGptPlanCatalogSession();
  const rejected = assert.rejects(grantSignIn(session, fixture, consent.signal), /sign-in canceled/);
  await awaitingSignature;
  consent.abort();
  await rejected;
  release();
  await new Promise(resolve => setImmediate(resolve));
  let requests = 0;
  await assert.rejects(session.loadAuthorizedCatalog(async () => { requests++; }), /plan access unavailable/);
  assert.equal(requests, 0);
});

test("SIWC discards an expired grant during verification and never captures on identity-only sign-in", async () => {
  const session = createChatGptPlanCatalogSession();
  let elapsed = 100;
  const delayed = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => elapsed,
    signature: async claims => { elapsed = 120; return claims; },
  });
  const neverSend = async () => { assert.fail("must not send"); };
  await assert.rejects(grantSignIn(session, delayed), /access grant expired/);
  await assert.rejects(session.loadAuthorizedCatalog(neverSend), /plan access unavailable/);
  const old = await makePlanSessionFixture({ tokenUrl: tokenEndpoint, tokenFields: grantFields });
  await session.finishSignIn(old.attempt, old.callback, { approved: true, signal: new AbortController().signal }, old.adapters);
  await assert.rejects(session.loadAuthorizedCatalog(neverSend), /plan access unavailable/);
});

const jwksEndpoint = "https://auth.openai.com/.well-known/jwks.json";
const signingAlgorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const fixtureHeader = { alg: "RS256", typ: "JWT", kid: "local-key" };
const claimsFixture = { iss: "https://auth.openai.com", aud: "fixture-client", sub: "local-subject" };
const b64Json = value => Buffer.from(JSON.stringify(value)).toString("base64url");
let rsaFixture;
function signingFixture() {
  rsaFixture ??= (async () => {
    const pair = await webcrypto.subtle.generateKey({
      ...signingAlgorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
    }, true, ["sign", "verify"]);
    const real = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
    const jwk = { ...real, kid: fixtureHeader.kid, alg: "RS256", use: "sig" };
    const sign = async claims => {
      const prefix = b64Json(fixtureHeader) + "." + b64Json(claims);
      const signature = await webcrypto.subtle.sign(signingAlgorithm.name, pair.privateKey, Buffer.from(prefix));
      return prefix + "." + Buffer.from(signature).toString("base64url");
    };
    return { jwk, sign, token: await sign(claimsFixture) };
  })();
  return rsaFixture;
}
function jwksResponse(keys, { url = jwksEndpoint, redirected = false } = {}) {
  const local = new Response(JSON.stringify({ keys }), { headers: { "content-type": "application/json" } });
  return { ok: local.ok, status: local.status, headers: local.headers, body: local.body, url, redirected };
}

test("SIWC ID token verifier uses WebCrypto and a fixed, credential-free JWKS request", async () => {
  const { jwk, token } = await signingFixture();
  let requests = 0;
  const verify = createChatGptIdSignatureVerifier({ subtle: webcrypto.subtle, async request(url, init) {
    requests++;
    assert.equal(url, jwksEndpoint);
    assert.equal(init.method, "GET");
    assert.deepEqual(init.headers, { Accept: "application/json" });
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    return jwksResponse([{ ...jwk, kid: "prior-key" }, jwk]);
  } });
  assert.deepEqual(await verify(token), claimsFixture);
  const [header, , signature] = token.split(".");
  await assert.rejects(verify(header + "." + b64Json({ ...claimsFixture, sub: "other" }) + "." + signature),
    /signature could not be verified/);
  assert.equal(requests, 2);
});

test("SIWC ID token verifier rejects header-provided key sources and algorithm changes before I/O", async () => {
  const { token } = await signingFixture();
  const [, payload, signature] = token.split(".");
  let requests = 0;
  const verify = createChatGptIdSignatureVerifier({ subtle: webcrypto.subtle, async request() { requests++; } });
  for (const header of [
    { ...fixtureHeader, jku: "https://fixture.invalid/jwks" },
    { ...fixtureHeader, jwk: {} },
    { ...fixtureHeader, crit: ["example"] },
    { ...fixtureHeader, alg: "HS256" },
    { ...fixtureHeader, kid: "" },
  ]) await assert.rejects(verify([b64Json(header), payload, signature].join(".")), /signature could not be verified/);
  assert.equal(requests, 0);
});

test("SIWC ID token verifier rejects foreign keys transport, ambiguous keys, and missing or weak RSA keys", async () => {
  const { jwk, token } = await signingFixture();
  for (const [keys, options] of [
    [[jwk], { url: "https://fixture.invalid/keys" }],
    [[jwk], { redirected: true }],
    [[jwk, jwk], {}],
    [[{ ...jwk, kid: "unknown" }], {}],
    [[{ ...jwk, n: Buffer.alloc(128, 0xff).toString("base64url") }], {}],
    [[{ ...jwk, key_ops: ["sign"] }], {}],
    [[{ ...jwk, use: "enc" }], {}],
    [[{ ...jwk, alg: "RS384" }], {}],
  ]) {
    const verify = createChatGptIdSignatureVerifier({ subtle: webcrypto.subtle,
      request: async () => jwksResponse(keys, options) });
    await assert.rejects(verify(token), /signature could not be verified/);
  }
});

test("SIWC ID token verifier never returns claims after JWKS cancellation or during delayed verification", async () => {
  const { jwk, token } = await signingFixture();
  const controller = new AbortController();
  let start, release;
  const started = new Promise(resolve => { start = resolve; });
  let cancelledBody = 0;
  const verify = createChatGptIdSignatureVerifier({ subtle: webcrypto.subtle,
    request: (_url, init) => new Promise(resolve => {
      start(init.signal);
      release = () => resolve({ ok: true, status: 200, url: jwksEndpoint, redirected: false,
        headers: new Headers({ "content-type": "application/json" }),
        body: new ReadableStream({ cancel() { cancelledBody++; } }),
      });
    }),
  });
  const result = assert.rejects(verify(token, controller.signal), /identity check cancelled/);
  const transportSignal = await started;
  controller.abort();
  await result;
  assert.equal(transportSignal.aborted, true);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancelledBody, 1);

  const cryptoAbort = new AbortController();
  const delayed = createChatGptIdSignatureVerifier({ request: async () => jwksResponse([jwk]),
    subtle: {
      importKey: (...args) => webcrypto.subtle.importKey(...args),
      async verify(...args) {
        const valid = await webcrypto.subtle.verify(...args);
        cryptoAbort.abort();
        return valid;
      },
    },
  });
  await assert.rejects(delayed(token, cryptoAbort.signal), /identity check cancelled/);
});

async function signedGrantFixture(patch = {}, request, { subject, accessToken = grantFields.access_token } = {}) {
  const { jwk, sign } = await signingFixture();
  const tokenFields = { ...grantFields, access_token: accessToken };
  const flow = await makePlanSessionFixture({ subject, tokenUrl: tokenEndpoint, tokenFields });
  tokenFields.id_token = await sign({ ...flow.claims, ...patch });
  const { nowSeconds, request: exchange } = flow.adapters;
  return { ...flow, adapters: { nowSeconds, request: exchange,
    signatureVerification: { subtle: webcrypto.subtle, request: request ?? (async () => jwksResponse([jwk])) },
  } };
}

test("SIWC real signature gates the synthetic OAuth grant and catalog adapter", async () => {
  const session = createChatGptPlanCatalogSession();
  let requests = 0;
  const catalog = async (url, init) => {
    requests++;
    assert.equal(url, modelEndpoint);
    assert.equal(init.headers.Authorization, "Bearer fixture.grant");
    return grantResponse();
  };
  const good = await signedGrantFixture();
  assert.equal(await grantSignIn(session, good), "verified");
  assert.deepEqual(await session.loadAuthorizedCatalog(catalog), [{ slug: "fixture:grant", displayName: "grant" }]);
  for (const claims of [
    { iss: "https://fixture.invalid" }, { aud: "otro-client" }, { nonce: "another" }, { exp: 100 },
  ]) {
    await assert.rejects(grantSignIn(session, await signedGrantFixture(claims)));
    await assert.rejects(session.loadAuthorizedCatalog(catalog), /plan access unavailable/);
  }
  assert.equal(requests, 1);
});

test("SIWC revoking during key fetch aborts the signed OAuth attempt before catalog", async () => {
  const session = createChatGptPlanCatalogSession();
  const consent = new AbortController();
  let entered, finishKeys;
  const waiting = new Promise(resolve => { entered = resolve; });
  const flow = await signedGrantFixture({}, (_url, init) => new Promise(resolve => {
    finishKeys = resolve;
    entered(init.signal);
  }));
  const canceled = assert.rejects(grantSignIn(session, flow, consent.signal), /sign-in canceled/);
  const transportSignal = await waiting;
  consent.abort();
  await canceled;
  assert.equal(transportSignal.aborted, true);
  let discards = 0;
  finishKeys({ ok: true, status: 200, url: jwksEndpoint, redirected: false,
    headers: new Headers({ "content-type": "application/json" }),
    body: new ReadableStream({ cancel() { discards++; } }),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discards, 1);
  let catalogRequests = 0;
  await assert.rejects(session.loadAuthorizedCatalog(async () => { catalogRequests++; }), /plan access unavailable/);
  assert.equal(catalogRequests, 0);
});

test("SIWC passes only selected RSA public bytes and the signed input to the native provider interface", async () => {
  const { jwk, token } = await signingFixture();
  const controller = new AbortController();
  const [header, payload, signature] = token.split(".");
  let used = 0;
  const verify = createChatGptIdSignatureVerifier({
    request: async () => jwksResponse([jwk]),
    async verifyRs256(input, signal) {
      used++;
      assert.equal(signal, controller.signal);
      assert.deepEqual(Buffer.from(input.modulus), Buffer.from(jwk.n, "base64url"));
      assert.deepEqual(Buffer.from(input.exponent), Buffer.from(jwk.e, "base64url"));
      assert.deepEqual(Buffer.from(input.signature), Buffer.from(signature, "base64url"));
      assert.equal(Buffer.from(input.data).toString("ascii"), header + "." + payload);
      const key = await webcrypto.subtle.importKey("jwk", jwk, signingAlgorithm, false, ["verify"]);
      return webcrypto.subtle.verify(signingAlgorithm.name, key, input.signature, input.data);
    },
  });
  assert.deepEqual(await verify(token, controller.signal), claimsFixture);
  assert.equal(used, 1);
});

test("the Android QA fixture verifies signed claims and links two offline turns before revocation", async () => {
  const marker = randomUUID().replace(/-/g, "");
  let checks = 0;
  let outputs = [];
  await checkLocalRsaCatalogFlow(async ({ modulus, exponent, data, signature }) => {
    checks++;
    const key = await webcrypto.subtle.importKey("jwk", {
      kty: "RSA", n: Buffer.from(modulus).toString("base64url"), e: Buffer.from(exponent).toString("base64url"),
    }, signingAlgorithm, false, ["verify"]);
    const matches = await webcrypto.subtle.verify(signingAlgorithm.name, key, signature, data);
    outputs.push(matches);
    return matches;
  }, new AbortController().signal, marker);
  assert.equal(checks, 3);
  assert.deepEqual(outputs, [true, false, true]);
  await assert.rejects(checkLocalRsaCatalogFlow(async () => true, new AbortController().signal, marker),
    /fixture mismatch|unexpectedly authorized/);
  const canceled = new AbortController();
  canceled.abort();
  await assert.rejects(checkLocalRsaCatalogFlow(async () => { assert.fail("verification after abort"); },
    canceled.signal, marker), /fixture mismatch/);
  await assert.rejects(checkLocalRsaCatalogFlow(async () => { assert.fail("verification without a marker"); },
    new AbortController().signal, "invalid"), /fixture mismatch/);
});

const responsesEndpoint = "https://api.openai.com/v1/responses";
const authorizedTurn = {
  model: "fixture:grant",
  messages: [{ role: "user", content: "Локальный текстовый запрос 🌿" }],
  requireServerOutputCap: false,
};
function offlineTextResponse(message, url = responsesEndpoint, redirected = false) {
  const { delta, completed } = turnFrames(message, "offline_fixture");
  const out = new Response(delta + completed, { headers: { "content-type": "text/event-stream" } });
  return { url, redirected, ok: out.ok, status: out.status, body: out.body, headers: out.headers };
}

test("a signed grant and its authenticated catalog allow one explicitly configured offline text turn", async () => {
  const session = createChatGptPlanCatalogSession();
  const controller = new AbortController();
  const flow = await signedGrantFixture();
  let requests = 0;
  const send = async (url, init) => {
    requests++;
    assert.equal(url, responsesEndpoint);
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.deepEqual(init.headers, { Accept: "text/event-stream", "Content-Type": "application/json",
      Authorization: "Bearer fixture.grant" });
    assert.deepEqual(JSON.parse(init.body), {
      model: authorizedTurn.model, input: authorizedTurn.messages, stream: true, store: false,
    });
    return offlineTextResponse("Локальная реплика 🌿");
  };
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, send, controller.signal), /authorization unavailable/);
  assert.equal(await grantSignIn(session, flow, controller.signal), "verified");
  await session.loadCatalog(async () => catalogResponse("grant")); // Not authenticated; must not authorize text.
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, send, controller.signal), /authorization unavailable/);
  const externalModels = await session.loadAuthorizedCatalog(async () => grantResponse());
  externalModels.splice(0, 1, { slug: "fixture:tampered", displayName: "tampered" });
  await assert.rejects(session.exchangeAuthorizedText({ ...authorizedTurn, model: "fixture:tampered" },
    send, controller.signal), /authorization unavailable/);
  await assert.rejects(session.exchangeAuthorizedText({ ...authorizedTurn, requireServerOutputCap: undefined },
    send, controller.signal), /does not enforce a server output cap/);
  assert.equal(await session.exchangeAuthorizedText(authorizedTurn, send, controller.signal), "Локальная реплика 🌿");
  controller.abort();
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, send, new AbortController().signal));
  assert.equal(requests, 1);
});

test("revoking a text grant while waiting for headers aborts transport and discards a late body", async () => {
  const session = createChatGptPlanCatalogSession();
  const consent = new AbortController();
  const caller = new AbortController();
  assert.equal(await grantSignIn(session, await signedGrantFixture(), consent.signal), "verified");
  await session.loadAuthorizedCatalog(async () => grantResponse());
  let entered, release;
  let opens = 0, discarded = 0;
  const during = new Promise(resolve => { entered = resolve; });
  const result = session.exchangeAuthorizedText(authorizedTurn, (_url, init) => new Promise(resolve => {
    opens++;
    entered(init.signal);
    release = () => resolve({
      ...offlineTextResponse("not published"),
      body: new ReadableStream({ cancel() { discarded++; } }),
    });
  }), caller.signal);
  const canceled = assert.rejects(result, /text request cancelled/);
  const transportSignal = await during;
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => {
    opens++;
    return offlineTextResponse("never sent");
  }, caller.signal), /authorization unavailable/);
  consent.abort();
  await canceled;
  assert.equal(transportSignal.aborted, true);
  assert.equal(caller.signal.aborted, false);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discarded, 1);
  assert.equal(opens, 1);
});

test("a pre-cancelled catalog refresh preserves an active authorized text request", { timeout: 2000 }, async () => {
  const session = createChatGptPlanCatalogSession();
  await grantSignIn(session, await signedGrantFixture());
  await session.loadAuthorizedCatalog(async () => grantResponse());
  let entered, finish;
  const waiting = new Promise(resolve => { entered = resolve; });
  const result = session.exchangeAuthorizedText(authorizedTurn, (_url, init) => new Promise(resolve => {
    finish = resolve;
    entered(init.signal);
  }), new AbortController().signal);
  const completed = result.then(value => ({ value }), error => ({ error }));
  const transport = await waiting;
  await assert.rejects(session.loadAuthorizedCatalog(async () => {
    assert.fail("cancelled refresh attempted to open a catalog");
  }, AbortSignal.abort()), /catalog cancelled/);
  finish(offlineTextResponse("исходный запрос"));
  assert.equal(transport.aborted, false);
  assert.deepEqual(await completed, { value: "исходный запрос" });
  assert.equal(await session.exchangeAuthorizedText(authorizedTurn, async () => offlineTextResponse("следующий"),
    new AbortController().signal), "следующий");
  session.revoke();
});

test("replacing a signed account discards the old pending text and only uses the new catalog",
  { timeout: 2000 }, async () => {
    const session = createChatGptPlanCatalogSession();
    const previousConsent = new AbortController();
    const nextConsent = new AbortController();
    const caller = new AbortController();
    await grantSignIn(session, await signedGrantFixture(), previousConsent.signal);
    await session.loadAuthorizedCatalog(async () => grantResponse());
    const next = await signedGrantFixture({}, undefined, {
      subject: "synthetic-second-account", accessToken: "fixture.next",
    });
    let entered, finish, discarded = 0;
    const pending = new Promise(resolve => { entered = resolve; });
    const text = session.exchangeAuthorizedText(authorizedTurn, (_url, init) => new Promise(resolve => {
      assert.equal(init.headers.Authorization, "Bearer fixture.grant");
      finish = resolve;
      entered(init.signal);
    }), caller.signal);
    const canceled = assert.rejects(text, /text request cancelled/);
    const outgoing = await pending;
    assert.equal(await grantSignIn(session, next, nextConsent.signal), "verified");
    await canceled;
    assert.equal(outgoing.aborted, true);
    assert.equal(caller.signal.aborted, false);
    await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => assert.fail("old model sent"),
      caller.signal), /authorization unavailable/);
    await session.loadAuthorizedCatalog(async (_url, init) => {
      assert.equal(init.headers.Authorization, "Bearer fixture.next");
      return grantResponse("next");
    });
    previousConsent.abort();
    finish({ ...offlineTextResponse("старый ответ"), body: new ReadableStream({ cancel() { discarded++; } }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(discarded, 1);
    await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => assert.fail("old model sent"),
      caller.signal), /authorization unavailable/);
    assert.equal(await session.exchangeAuthorizedText({ ...authorizedTurn, model: "fixture:next" }, async (_url, init) => {
      assert.equal(init.headers.Authorization, "Bearer fixture.next");
      assert.equal(JSON.parse(init.body).model, "fixture:next");
      return offlineTextResponse("ответ нового сеанса");
    }, caller.signal), "ответ нового сеанса");
    assert.equal(nextConsent.signal.aborted, false);
    session.revoke();
  });

test("refresh, expiry or redirect cannot return a stale text reply", async () => {
  const session = createChatGptPlanCatalogSession();
  let now = 100;
  const flow = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now,
  });
  const caller = new AbortController();
  await grantSignIn(session, flow);
  await session.loadAuthorizedCatalog(async () => grantResponse());
  let opened = 0;
  for (const [url, redirected] of [[responsesEndpoint, true], ["https://fixture.invalid/responses", false]]) {
    await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => {
      opened++;
      return offlineTextResponse("not published", url, redirected);
    }, caller.signal), /response unavailable/);
  }
  let enter, finish;
  const waiting = new Promise(resolve => { enter = resolve; });
  const pending = session.exchangeAuthorizedText(authorizedTurn, (_url, init) => new Promise(resolve => {
    opened++;
    enter(init.signal);
    finish = resolve;
  }), caller.signal);
  const canceled = assert.rejects(pending, /request cancelled/);
  const signal = await waiting;
  await session.loadAuthorizedCatalog(async () => grantResponse());
  await canceled;
  assert.equal(signal.aborted, true);
  finish(offlineTextResponse("replaced"));
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => {
    opened++;
    now = 120;
    return offlineTextResponse("expired");
  }, caller.signal), /request cancelled/);
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => {
    opened++;
    return offlineTextResponse("not sent");
  }, caller.signal), /authorization unavailable/);
  assert.equal(opened, 4);
  session.revoke();
});

test("a grant observed expired by a text operation never returns after clock rollback", async () => {
  let now = 100;
  const session = createChatGptPlanCatalogSession();
  const flow = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now,
  });
  await grantSignIn(session, flow);
  await session.loadAuthorizedCatalog(async () => grantResponse());
  const caller = new AbortController().signal;
  now = 120;
  let opens = 0;
  const text = async () => {
    opens++;
    return offlineTextResponse("expired grant");
  };
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, text, caller), /authorization unavailable/);
  now = 119;
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, text, caller), /authorization unavailable/);
  await assert.rejects(session.loadAuthorizedCatalog(async () => {
    opens++;
    return grantResponse();
  }), /plan access unavailable/);
  assert.equal(opens, 0);
  session.revoke();
});

test("a grant that expires while reading the catalog is not reused after clock rollback", async () => {
  let now = 100;
  const session = createChatGptPlanCatalogSession();
  const flow = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now,
  });
  await grantSignIn(session, flow);
  await assert.rejects(session.loadAuthorizedCatalog(async () => {
    const model = grantResponse();
    now = 120;
    return model;
  }), /catalog cancelled/);
  now = 119;
  let opens = 0;
  await assert.rejects(session.loadAuthorizedCatalog(async () => {
    opens++;
    return grantResponse();
  }), /plan access unavailable/);
  assert.equal(opens, 0);
  session.revoke();
});

test("overlapping authorized refreshes release the old reader and only publish the newest catalog",
  { timeout: 2000 }, async () => {
    const session = createChatGptPlanCatalogSession();
    await grantSignIn(session, await signedGrantFixture());
    const olderCaller = new AbortController();
    const newerCaller = new AbortController();
    let notify, count = 0, discarded = 0;
    const reading = new Promise(resolve => { notify = resolve; });
    const body = new ReadableStream({
      pull(controller) {
        if (++count === 1) controller.enqueue(new TextEncoder().encode('{"models":['));
        else notify();
      },
      cancel() { discarded++; },
    });
    try {
      const earlier = session.loadAuthorizedCatalog(async () => ({ ...grantResponse("previous"), body }),
        olderCaller.signal);
      const canceled = assert.rejects(earlier, /catalog cancelled/);
      await reading;
      assert.deepEqual(await session.loadAuthorizedCatalog(async () => grantResponse("latest"), newerCaller.signal),
        [{ slug: "fixture:latest", displayName: "latest" }]);
      await canceled;
      assert.equal(discarded, 1);
      assert.equal(body.locked, false);
      assert.equal(olderCaller.signal.aborted, false);
      olderCaller.abort();
      assert.equal(newerCaller.signal.aborted, false);
      await assert.rejects(session.exchangeAuthorizedText({ ...authorizedTurn, model: "fixture:previous" },
        async () => assert.fail("stale model reached text transport"), newerCaller.signal), /authorization unavailable/);
      assert.equal(await session.exchangeAuthorizedText({ ...authorizedTurn, model: "fixture:latest" },
        async () => offlineTextResponse("latest catalog only"), newerCaller.signal), "latest catalog only");
    } finally {
      session.revoke();
    }
  });

test("old catalog headers arriving after account replacement cannot publish or cancel the new account",
  { timeout: 2000 }, async () => {
    const session = createChatGptPlanCatalogSession();
    const previousConsent = new AbortController();
    const nextConsent = new AbortController();
    await grantSignIn(session, await signedGrantFixture(), previousConsent.signal);
    const next = await signedGrantFixture({}, undefined, {
      subject: "synthetic-catalog-replacement", accessToken: "fixture.new-catalog",
    });
    let notify, finish, discarded = 0;
    const opened = new Promise(resolve => { notify = resolve; });
    try {
      const previous = session.loadAuthorizedCatalog((_url, init) => new Promise(resolve => {
        finish = resolve;
        notify(init.signal);
      }));
      const canceled = assert.rejects(previous, /catalog cancelled/);
      const outgoing = await opened;
      assert.equal(await grantSignIn(session, next, nextConsent.signal), "verified");
      await canceled;
      assert.equal(outgoing.aborted, true);
      assert.deepEqual(await session.loadAuthorizedCatalog(async (_url, init) => {
        assert.equal(init.headers.Authorization, "Bearer fixture.new-catalog");
        return grantResponse("replacement");
      }), [{ slug: "fixture:replacement", displayName: "replacement" }]);
      finish({ ...grantResponse("grant"), body: new ReadableStream({ cancel() { discarded++; } }) });
      previousConsent.abort();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(discarded, 1);
      assert.equal(nextConsent.signal.aborted, false);
      const caller = new AbortController();
      await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => assert.fail("old model sent"),
        caller.signal), /authorization unavailable/);
      assert.equal(await session.exchangeAuthorizedText({ ...authorizedTurn, model: "fixture:replacement" },
        async () => offlineTextResponse("new account only"), caller.signal), "new account only");
    } finally {
      session.revoke();
    }
  });

test("catalog grant expiry cancels before headers and discards a late body", { timeout: 2000 }, async () => {
  let now = 100;
  const session = createChatGptPlanCatalogSession();
  const caller = new AbortController();
  const flow = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now,
  });
  await grantSignIn(session, flow);
  now = 119.95;
  let opens = 0, discarded = 0, complete, inner;
  const result = session.loadAuthorizedCatalog((_url, init) => new Promise(resolve => {
    opens++;
    inner = init.signal;
    now = 119;
    complete = resolve;
  }), caller.signal);
  let stopTest;
  try {
    await Promise.race([
      assert.rejects(result, /catalog cancelled/),
      new Promise((_, reject) => { stopTest = setTimeout(() => reject(new Error("grant deadline missed")), 550); }),
    ]);
    assert.equal(inner.aborted, true);
    assert.equal(caller.signal.aborted, false);
    complete({ ...grantResponse(), body: new ReadableStream({ cancel() { discarded++; } }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(discarded, 1);
    await assert.rejects(session.loadAuthorizedCatalog(async () => {
      opens++;
      return grantResponse();
    }), /plan access unavailable/);
    assert.equal(opens, 1);
  } finally {
    clearTimeout(stopTest);
    caller.abort();
    session.revoke();
  }
});

test("catalog grant expiry releases a held JSON reader and never publishes partial models", { timeout: 2000 }, async () => {
  let now = 100;
  const session = createChatGptPlanCatalogSession();
  const caller = new AbortController();
  const flow = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now,
  });
  await grantSignIn(session, flow);
  now = 119.95;
  let pulls = 0, discarded = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (++pulls === 1) controller.enqueue(new TextEncoder().encode('{"models":['));
    },
    cancel() { discarded++; },
  });
  let stopTest;
  try {
    await Promise.race([
      assert.rejects(session.loadAuthorizedCatalog(async () => ({ ...grantResponse(), body }), caller.signal),
        /catalog cancelled/),
      new Promise((_, reject) => { stopTest = setTimeout(() => reject(new Error("grant deadline missed")), 550); }),
    ]);
    assert.ok(pulls >= 2, "catalog never read the partial JSON");
    assert.equal(discarded, 1);
    assert.equal(body.locked, false);
    assert.equal(caller.signal.aborted, false);
    await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, async () => assert.fail("expired catalog"),
      new AbortController().signal), /authorization unavailable/);
  } finally {
    clearTimeout(stopTest);
    caller.abort();
    session.revoke();
  }
});

test("the pending text grant deadline discards credentials before abort listeners run", { timeout: 2000 }, async () => {
  let now = 100;
  const session = createChatGptPlanCatalogSession();
  const flow = await makePlanSessionFixture({
    tokenUrl: tokenEndpoint, tokenFields: grantFields, nowSeconds: () => now,
  });
  await grantSignIn(session, flow);
  await session.loadAuthorizedCatalog(async () => grantResponse());
  now = 119.95;
  let probe;
  const opener = async (_url, init) => {
    now = 119; // The already-armed deadline must not depend on a later clock reading.
    init.signal.addEventListener("abort", () => {
      probe = assert.rejects(session.loadAuthorizedCatalog(async () => {
        assert.fail("expired credential reached a transport");
      }), /plan access unavailable/);
    }, { once: true });
    return new Promise(() => {});
  };
  await assert.rejects(session.exchangeAuthorizedText(authorizedTurn, opener,
    new AbortController().signal), /request cancelled/);
  assert.ok(probe, "request adapter never saw the cancellation");
  await probe;
  session.revoke();
});

test("cancelling one authorized stream releases its reader without revoking a later local turn", async () => {
  const session = createChatGptPlanCatalogSession();
  const consent = new AbortController();
  const caller = new AbortController();
  await grantSignIn(session, await signedGrantFixture(), consent.signal);
  await session.loadAuthorizedCatalog(async () => grantResponse());
  const { delta } = turnFrames("незавершённое сообщение", "partial_offline");
  let notifyRead, read = false, discarded = 0;
  const reading = new Promise(resolve => { notifyRead = resolve; });
  const held = new ReadableStream({
    pull(controller) {
      if (!read) {
        read = true;
        controller.enqueue(new TextEncoder().encode(delta));
        return;
      }
      notifyRead();
    },
    cancel() { discarded++; },
  });
  const result = session.exchangeAuthorizedText(authorizedTurn, async () => ({
    ...offlineTextResponse("unused"),
    body: held,
  }), caller.signal);
  const canceled = assert.rejects(result, /text request cancelled/);
  await reading;
  caller.abort();
  await canceled;
  assert.equal(discarded, 1);
  assert.equal(consent.signal.aborted, false);
  assert.equal(await session.exchangeAuthorizedText(authorizedTurn,
    async () => offlineTextResponse("следующий запрос"), new AbortController().signal), "следующий запрос");
  session.revoke();
});

test("foreground consent reserves one bind; a late listener after blur closes without reading storage", async () => {
  const firstBind = Promise.withResolvers();
  let bindCount = 0, closed = 0, loads = 0;
  const makeBound = () => ({
    listener: { address: "127.0.0.1", port: 43219, close: () => { closed++; } },
    client: { kind: "register" },
    crypto: { random32: () => new Uint8Array(32).fill(3), sha256: async () => new Uint8Array(32).fill(5) },
    now: () => 10_000,
  });
  const control = createForegroundChatGptConsent(() => {
    bindCount++;
    return bindCount === 1 ? firstBind.promise : Promise.resolve(makeBound());
  }, async () => { loads++; return "urn:uuid:12345678-1234-4222-8333-123456789abc"; });
  assert.equal(await control.beginFromPress(), undefined);
  assert.equal(bindCount, 0);
  control.setForeground(true);
  assert.equal(bindCount, 0);
  const old = control.beginFromPress();
  assert.equal(await control.beginFromPress(), undefined);
  control.setForeground(false);
  control.setForeground(true);
  assert.equal(await control.beginFromPress(), undefined);
  firstBind.resolve(makeBound());
  assert.equal(await old, undefined);
  assert.deepEqual([bindCount, closed, loads], [1, 1, 0]);

  const fresh = await control.beginFromPress();
  try {
    assert.ok(fresh);
    assert.deepEqual([bindCount, closed, loads], [2, 1, 1]);
    control.setForeground(false);
    assert.throws(() => fresh.completeForExchange("http://127.0.0.1:43219/auth/callback"), /no longer active/);
    fresh.cancel();
    assert.equal(closed, 2);
  } finally { control.cancel(); }
});

test("foreground consent aborts after bind while storage is pending and never publishes a late result", async () => {
  const held = Promise.withResolvers(), storageEntered = Promise.withResolvers();
  let closed = 0;
  const control = createForegroundChatGptConsent(async () => ({
    listener: { address: "127.0.0.1", port: 43219, close: () => { closed++; } },
    client: { kind: "register" },
    crypto: { random32: () => { throw new Error("Must not start OAuth"); }, sha256: async () => new Uint8Array(32) },
    now: () => 10_000,
  }), () => {
    storageEntered.resolve();
    return held.promise;
  });
  control.setForeground(true);
  const pending = control.beginFromPress();
  await storageEntered.promise;
  control.cancel();
  assert.equal(await pending, undefined);
  held.resolve("urn:uuid:12345678-1234-4222-8333-123456789abc");
  await held.promise;
  assert.equal(closed, 1);
});

const { createMockBrowserHandoff } = await import("./mock-chatgpt-browser-handoff.mjs");

async function browserHandoffFixture(seed = 10, tabAdapter) {
  let time = 10_000, closed = 0, calls = 0, attempts = 0;
  let acknowledge, scheduled, adapterError;
  const now = () => time;
  const deadline = now() + 180_000;
  const attempt = await prepareBoundChatGptPlanAttempt({
    listener: { address: "127.0.0.1", port: 43210, close: () => { closed++; } },
    client: { kind: "register" },
    hostId: "urn:uuid:12345678-1234-4222-8333-123456789abc",
    signal: new AbortController().signal,
    crypto: { random32: () => new Uint8Array(32).fill(++seed),
      sha256: async () => new Uint8Array(32).fill(7) },
    now,
  });
  const control = createMockBrowserHandoff({
    attempt: {
      ...attempt,
      completeForExchange(url) {
        attempts++;
        return attempt.completeForExchange(url);
      },
    },
    now, deadline,
    schedule(expire, delay) {
      assert.equal(delay, 180_000);
      scheduled = expire;
      return () => { scheduled = undefined; };
    },
    launch(url, acknowledgeOpen) {
      calls++;
      assert.equal(url, attempt.authorizationUrl);
      if (adapterError) throw adapterError;
      acknowledge = acknowledgeOpen;
      tabAdapter?.(acknowledgeOpen);
    },
  });
  const params = new URL(attempt.authorizationUrl).searchParams;
  const callback = params.get("redirect_uri") + "?" + new URLSearchParams({
    state: params.get("state"), code: "synthetic-code", client_id: "fixture-client",
  });
  return { control, callback, deadline,
    activate() { control.setRouteFocused(true); control.setAppActive(true); },
    acknowledge(opened) { acknowledge?.(opened); },
    setTime(value) { time = value; }, expire() { time = deadline; scheduled?.(); },
    failAdapter() { adapterError = Error("synthetic adapter details must not escape"); },
    counts() { return { calls, closed, attempts }; },
  };
}

test("mock browser handoff needs explicit press and open acknowledgment before accepting one callback", async () => {
  const f = await browserHandoffFixture();
  const c = f.control;
  try {
    assert.equal(c.openFromPress(), false);
    f.activate();
    assert.deepEqual(f.counts(), { calls: 0, closed: 0, attempts: 0 });
    assert.equal(c.openFromPress(), true);
    assert.equal(c.openFromPress(), false);
    c.setAppActive(false);
    assert.equal(c.receiveCallback(f.callback), undefined);
    c.setAppActive(true);
    assert.equal(c.receiveCallback(f.callback), undefined);
    assert.deepEqual(f.counts(), { calls: 1, closed: 0, attempts: 0 });
    f.acknowledge(true);
    c.setAppActive(false);
    assert.equal(c.receiveCallback(f.callback.replace(/state=[^&]+/, "state=stale")), undefined);
    const accepted = c.receiveCallback(f.callback);
    assert.equal(accepted?.callback.kind, "registration-candidate");
    assert.equal(c.receiveCallback(f.callback), undefined);
    assert.deepEqual(f.counts(), { calls: 1, closed: 1, attempts: 2 });
    c.cancel();
    assert.equal(accepted.isCurrent(), false);
    assert.deepEqual(f.counts(), { calls: 1, closed: 1, attempts: 2 });
  } finally { c.cancel(); }
});

for (const reason of ["route blur", "cancel", "adapter refusal", "dismissed", "deadline"]) {
  test("mock browser handoff cannot revive after " + reason, async () => {
    const f = await browserHandoffFixture();
    const c = f.control;
    try {
      f.activate();
      f.setTime(f.deadline - 1);
      assert.equal(c.openFromPress(), true);
      c.setAppActive(false);
      if (reason === "route blur") c.setRouteFocused(false);
      if (reason === "cancel") c.cancel();
      if (reason === "adapter refusal") f.acknowledge(false);
      if (reason === "dismissed") c.browserDismissed();
      if (reason === "deadline") f.expire();
      f.acknowledge(true);
      f.activate();
      assert.equal(c.receiveCallback(f.callback), undefined);
      assert.equal(c.openFromPress(), false);
      assert.deepEqual(f.counts(), { calls: 1, closed: 1, attempts: 0 });
    } finally { c.cancel(); }
  });
}

test("mock browser handoff closes on launch failure and a fresh attempt rejects the old callback", async () => {
  const old = await browserHandoffFixture();
  const fresh = await browserHandoffFixture(20);
  try {
    old.activate();
    old.failAdapter();
    assert.equal(old.control.openFromPress(), false);
    assert.deepEqual(old.counts(), { calls: 1, closed: 1, attempts: 0 });
    fresh.activate();
    assert.equal(fresh.control.openFromPress(), true);
    fresh.acknowledge(true);
    assert.equal(fresh.control.receiveCallback(old.callback), undefined);
    assert.equal(fresh.control.receiveCallback(fresh.callback)?.callback.kind, "registration-candidate");
    assert.deepEqual(fresh.counts(), { calls: 1, closed: 1, attempts: 2 });
  } finally {
    old.control.cancel();
    fresh.control.cancel();
  }
});

test("mock browser callback checks the original deadline even before its timer runs", async () => {
  const f = await browserHandoffFixture();
  try {
    f.activate();
    assert.equal(f.control.openFromPress(), true);
    f.acknowledge(true);
    f.setTime(f.deadline);
    assert.equal(f.control.receiveCallback(f.callback), undefined);
    assert.deepEqual(f.counts(), { calls: 1, closed: 1, attempts: 0 });
  } finally { f.control.cancel(); }
});

test("mock browser handoff cancels on background before any press", async () => {
  const f = await browserHandoffFixture();
  try {
    f.activate();
    f.control.setAppActive(false);
    f.activate();
    assert.equal(f.control.openFromPress(), false);
    assert.deepEqual(f.counts(), { calls: 0, closed: 1, attempts: 0 });
  } finally { f.control.cancel(); }
});

test("mock browser handoff closes after an accepted denial without permitting a second callback", async () => {
  const f = await browserHandoffFixture();
  try {
    f.activate();
    assert.equal(f.control.openFromPress(), true);
    f.acknowledge(true);
    const denied = new URL(f.callback);
    denied.searchParams.delete("code");
    denied.searchParams.delete("client_id");
    denied.searchParams.set("error", "access_denied");
    assert.equal(f.control.receiveCallback(denied.href)?.callback.kind, "denied");
    assert.equal(f.control.receiveCallback(f.callback), undefined);
    assert.deepEqual(f.counts(), { calls: 1, closed: 1, attempts: 1 });
  } finally { f.control.cancel(); }
});


// Model the AndroidX events as test data only. Neither an Intent dispatch,
// navigation, nor hiding a tab is an authenticated OAuth callback.
const TAB_SHOWN = 5, TAB_HIDDEN = 6, NAVIGATION_STARTED = 1;

function syntheticCustomTabs() {
  let onNavigation;
  let dispatched = 0;
  return {
    dispatch(acknowledge) {
      dispatched++;
      onNavigation = event => {
        if (event === TAB_SHOWN) acknowledge(true);
      };
    },
    emit(event) { onNavigation?.(event); },
    count() { return dispatched; },
  };
}

test("AndroidX fixture: dispatch, navigation and foreground do not stand in for tab visibility", async () => {
  const tabs = syntheticCustomTabs();
  const f = await browserHandoffFixture(10, tabs.dispatch);
  const c = f.control;
  try {
    f.activate();
    assert.equal(c.openFromPress(), true);
    assert.equal(tabs.count(), 1);
    c.setAppActive(false);
    tabs.emit(NAVIGATION_STARTED);
    c.setAppActive(true);
    assert.equal(c.receiveCallback(f.callback), undefined);
    tabs.emit(TAB_HIDDEN);
    assert.equal(c.receiveCallback(f.callback), undefined);
    assert.deepEqual(f.counts(), { calls: 1, closed: 0, attempts: 0 });
    tabs.emit(TAB_SHOWN);
    tabs.emit(TAB_SHOWN);
    tabs.emit(TAB_HIDDEN); // Hidden alone is not proof of dismissal.
    assert.equal(c.receiveCallback(f.callback)?.callback.kind, "registration-candidate");
    assert.equal(c.receiveCallback(f.callback), undefined);
    assert.deepEqual(f.counts(), { calls: 1, closed: 1, attempts: 1 });
  } finally { c.cancel(); }
});

test("AndroidX fixture: visibility from an old tab cannot open a newer attempt", async () => {
  const oldTabs = syntheticCustomTabs(), freshTabs = syntheticCustomTabs();
  const old = await browserHandoffFixture(10, oldTabs.dispatch);
  const fresh = await browserHandoffFixture(20, freshTabs.dispatch);
  try {
    old.activate();
    assert.equal(old.control.openFromPress(), true);
    old.control.setRouteFocused(false);
    fresh.activate();
    assert.equal(fresh.control.openFromPress(), true);
    oldTabs.emit(TAB_SHOWN);
    assert.equal(old.control.receiveCallback(old.callback), undefined);
    assert.equal(fresh.control.receiveCallback(fresh.callback), undefined);
    freshTabs.emit(TAB_SHOWN);
    assert.equal(fresh.control.receiveCallback(old.callback), undefined);
    assert.equal(fresh.control.receiveCallback(fresh.callback)?.callback.kind, "registration-candidate");
    assert.deepEqual(old.counts(), { calls: 1, closed: 1, attempts: 0 });
    assert.deepEqual(fresh.counts(), { calls: 1, closed: 1, attempts: 2 });
  } finally {
    old.control.cancel();
    fresh.control.cancel();
  }
});

async function combinedForegroundTabHandoff(endBeforeShown) {
  const tabs = syntheticCustomTabs();
  let opens = 0, binds = 0, reads = 0, closes = 0, callbacks = 0;
  let byte = 30, time = 10_000;
  const now = () => time;
  const deadline = now() + 180_000;
  const foreground = createForegroundChatGptConsent(async signal => {
    assert.equal(signal.aborted, false);
    binds++;
    if (endBeforeShown === "bind deadline") time = deadline;
    return {
      listener: { address: "127.0.0.1", port: 43210, close: () => { closes++; } },
      client: { kind: "register" },
      crypto: { random32: () => new Uint8Array(32).fill(++byte),
        sha256: async () => new Uint8Array(32).fill(7) },
      now,
    };
  }, async () => {
    reads++;
    return "urn:uuid:12345678-1234-4222-8333-123456789abc";
  });
  let handoff;
  try {
    assert.equal(await foreground.beginFromPress(), undefined);
    assert.deepEqual({ binds, reads }, { binds: 0, reads: 0 });
    foreground.setForeground(true);
    const prepared = await foreground.beginFromPress();
    assert.ok(prepared);
    if (endBeforeShown === "bind deadline") {
      let timers = 0;
      handoff = createMockBrowserHandoff({
        attempt: prepared, now, deadline,
        launch() { opens++; },
        schedule() { timers++; return () => {}; },
      });
      handoff.setRouteFocused(true);
      handoff.setAppActive(true);
      assert.equal(handoff.openFromPress(), false);
      assert.deepEqual({ binds, opens, closes, timers }, { binds: 1, opens: 0, closes: 1, timers: 0 });
      handoff.cancel();
      assert.equal(closes, 1);
      return;
    }
    time += 3_500; // Elapsed preparation/transition time is not a new browser budget.
    const parsed = new URL(prepared.authorizationUrl).searchParams;
    const url = parsed.get("redirect_uri") + "?" + new URLSearchParams({
      state: parsed.get("state"), code: "synthetic-code", client_id: "fixture-client",
    });
    let deadlines = 0;
    handoff = createMockBrowserHandoff({
      attempt: { ...prepared, completeForExchange(value) {
        callbacks++;
        return prepared.completeForExchange(value);
      } },
      now, deadline,
      launch(expected, acknowledge) {
        assert.equal(expected, prepared.authorizationUrl);
        opens++;
        tabs.dispatch(acknowledge); // No browser intent, HTTP, or token exchange.
      },
      schedule(_expire, delay) {
        assert.equal(delay, 176_500);
        deadlines++;
        return () => { deadlines--; };
      },
    });
    handoff.setRouteFocused(true);
    handoff.setAppActive(true);
    assert.equal(opens, 0);
    assert.equal(handoff.openFromPress(), true);
    assert.equal(handoff.openFromPress(), false);
    handoff.setAppActive(false);
    tabs.emit(NAVIGATION_STARTED);
    assert.equal(handoff.receiveCallback(url), undefined);
    assert.equal(callbacks, 0);
    if (endBeforeShown) {
      if (endBeforeShown === "deadline") time = deadline; // Do not run the scheduled callback.
      else handoff.setRouteFocused(false);
      tabs.emit(TAB_SHOWN);
      assert.equal(handoff.receiveCallback(url), undefined);
      assert.equal(handoff.openFromPress(), false);
      assert.equal(deadlines, 0);
      assert.deepEqual({ binds, reads, opens, closes, callbacks }, { binds: 1, reads: 1, opens: 1, closes: 1, callbacks: 0 });
      const fresh = await foreground.beginFromPress();
      assert.ok(fresh);
      const freshParams = new URL(fresh.authorizationUrl).searchParams;
      const freshReturn = state => freshParams.get("redirect_uri") + "?" + new URLSearchParams({
        state, code: "synthetic-code", client_id: "fixture-client",
      });
      assert.notEqual(freshParams.get("state"), parsed.get("state"));
      assert.throws(() => fresh.completeForExchange(freshReturn(parsed.get("state"))));
      assert.equal(closes, 1);
      const freshAccepted = fresh.completeForExchange(freshReturn(freshParams.get("state")));
      assert.equal(freshAccepted.callback.kind, "registration-candidate");
      assert.equal(freshAccepted.isCurrent(), true);
      assert.throws(() => fresh.completeForExchange(freshReturn(freshParams.get("state"))));
      fresh.cancel();
      assert.equal(freshAccepted.isCurrent(), false);
      assert.deepEqual({ binds, reads, opens, closes, callbacks }, { binds: 2, reads: 2, opens: 1, closes: 2, callbacks: 0 });
      return;
    }
    tabs.emit(TAB_SHOWN);
    const accepted = handoff.receiveCallback(url);
    assert.equal(accepted?.callback.kind, "registration-candidate");
    assert.equal(accepted.isCurrent(), true);
    assert.equal(handoff.receiveCallback(url), undefined);
    assert.deepEqual({ binds, reads, opens, closes, callbacks }, { binds: 1, reads: 1, opens: 1, closes: 1, callbacks: 1 });
    foreground.setForeground(false);
    assert.equal(accepted.isCurrent(), false);
    handoff.setRouteFocused(false);
    assert.equal(deadlines, 0);
    assert.equal(closes, 1);
  } finally {
    handoff?.cancel();
    foreground.cancel();
  }
}

test("foreground preparation and local tab handoff consume one synthetic return together",
  () => combinedForegroundTabHandoff(false));
test("closing the prepared route before tab shown invalidates its delayed return",
  () => combinedForegroundTabHandoff("route closed"));
test("prepared QA rejects tab shown at the original deadline even before its timer runs",
  () => combinedForegroundTabHandoff("deadline"));

test("mock tab never dispatches when consent binding uses the full original budget",
  () => combinedForegroundTabHandoff("bind deadline"));
