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
hooks.deregister();

const text = "Локальный тест 🌿";
const event = value => "data: " + JSON.stringify(value) + "\n\n";
const delta = event({ type: "response.output_text.delta", sequence_number: 1, item_id: "msg_local",
  output_index: 0, content_index: 0, delta: text });
const completed = event({ type: "response.completed", sequence_number: 2, response: {
  status: "completed", output: [{ type: "message", status: "completed", role: "assistant", id: "msg_local",
    content: [{ type: "output_text", text }] }],
} });

test("bounded ChatGPT text: real loopback completion, EOF and peer close", { timeout: 8000 }, async () => {
  let markStarted, markClosed;
  const started = new Promise(resolve => { markStarted = resolve; });
  const closed = new Promise(resolve => { markClosed = resolve; });
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.headers.authorization) return res.writeHead(400).end();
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
    const open = path => signal => fetch(origin + path, { signal, redirect: "error" });
    assert.equal(await collectChatGptPlanTextResponse(open("/complete"), new AbortController().signal), text);
    await assert.rejects(collectChatGptPlanTextResponse(open("/eof"), new AbortController().signal),
      { message: "ChatGPT text response unavailable" });
    const abort = new AbortController();
    const response = collectChatGptPlanTextResponse(open("/cancel"), abort.signal);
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
  } finally {
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
});
