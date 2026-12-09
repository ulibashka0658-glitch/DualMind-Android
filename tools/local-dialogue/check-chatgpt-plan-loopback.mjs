import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Load the same extensionless TypeScript imports used by Metro, only for this fixture.
const root = new URL("../../context/language-model/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(root) && /^\.\/[a-z-]+$/.test(specifier)) {
      return next(specifier + ".ts", context);
    }
    return next(specifier, context);
  },
});
const { collectChatGptPlanTextResponse } = await import("../../context/language-model/chatgpt-plan-text-response.ts");
const { buildChatGptPlanRequestBody } = await import("../../context/language-model/chatgpt-plan-request-body.ts");
hooks.deregister();

const text = "Локальный тест 🌿";
const event = value => "data: " + JSON.stringify(value) + "\n\n";
const delta = event({ type: "response.output_text.delta", sequence_number: 1, item_id: "msg_local",
  output_index: 0, content_index: 0, delta: text });
const completed = event({ type: "response.completed", sequence_number: 2, response: {
  status: "completed", output: [{ type: "message", status: "completed", role: "assistant", id: "msg_local",
    content: [{ type: "output_text", text }] }],
} });

test("bounded ChatGPT text: loopback POST, policy refusal, EOF and peer close", { timeout: 8000 }, async () => {
  let markStarted, markClosed;
  const started = new Promise(resolve => { markStarted = resolve; });
  const closed = new Promise(resolve => { markClosed = resolve; });
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.headers["content-type"] !== "application/json" ||
        req.headers.authorization || req.headers.cookie) return res.writeHead(400).end();
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 128 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      requests.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
    } catch {
      return res.writeHead(400).end();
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
    const run = async (path, signal, input = request) => {
      const body = buildChatGptPlanRequestBody(input);
      return collectChatGptPlanTextResponse(innerSignal => {
        opened++;
        return fetch(origin + path, {
          method: "POST", headers: { "content-type": "application/json" },
          signal: innerSignal, redirect: "error", body,
        });
      }, signal);
    };
    await assert.rejects(run("/complete", active, { ...request, grantedScopes: [] }),
      { message: "ChatGPT plan scope unavailable" });
    await assert.rejects(run("/complete", active, { ...request, requireServerOutputCap: true }),
      { message: "ChatGPT plan does not enforce a server output cap" });
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(run("/complete", preAborted.signal), { message: "ChatGPT text request cancelled" });
    assert.equal(opened, 0, "policy refusal and prior cancellation must not call fetch");

    assert.equal(await run("/complete", active), text);
    assert.deepEqual(requests, [{ path: "/complete",
      body: { model: request.model, store: false, stream: true, input: request.messages },
    }]);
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
    assert.deepEqual(requests.map(({ path }) => path), ["/complete", "/eof", "/cancel"]);
  } finally {
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
});
