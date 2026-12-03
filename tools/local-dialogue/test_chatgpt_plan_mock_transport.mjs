import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { readMockStream } from "./chatgpt_plan_mock_transport.mjs";

async function withMock(handler, run) {
  let calls = 0;
  let entered, disconnected;
  const arrived = new Promise((resolve) => { entered = resolve; });
  const closed = new Promise((resolve) => { disconnected = resolve; });
  const server = createServer((request, response) => {
    calls++;
    response.once("close", disconnected);
    request.resume();
    handler(request, response);
    entered();
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  try {
    await run({ port: server.address().port, arrived, closed });
    assert.equal(calls, 1, "no retry or redirect");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function stall(_request, response) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write("data: partial\n\n");
}

test("caller cancellation aborts the connection while body is stalled", { timeout: 5000 }, async () => {
  await withMock(stall, async ({ port, arrived, closed }) => {
    const controller = new AbortController();
    const result = readMockStream({ port, signal: controller.signal, timeoutMs: 2000 });
    const check = assert.rejects(result, /mock request cancelled/);
    await arrived;
    controller.abort();
    await check;
    await closed;
  });
});

test("deadline aborts a live stalled socket", { timeout: 5000 }, async () => {
  await withMock(stall, async ({ port, closed }) => {
    await assert.rejects(readMockStream({ port, timeoutMs: 650 }), /deadline exceeded/);
    await closed;
  });
});

test("429 is returned without retry", { timeout: 5000 }, async () => {
  await withMock((_request, response) => response.writeHead(429).end(), async ({ port }) => {
    await assert.rejects(readMockStream({ port }), /HTTP status 429/);
  });
});

test("redirect is not followed even on the same host", { timeout: 5000 }, async () => {
  await withMock((_request, response) => response.writeHead(307, { location: "/next" }).end(),
    async ({ port }) => {
      await assert.rejects(readMockStream({ port }), TypeError);
    });
});

test("successful stream delivers bytes and no authorization header", { timeout: 5000 }, async () => {
  await withMock((request, response) => {
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.method, "POST");
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    response.end("data: ответ\n\n");
  }, async ({ port }) => {
    assert.equal((await readMockStream({ port })).toString("utf8"), "data: ответ\n\n");
  });
});
