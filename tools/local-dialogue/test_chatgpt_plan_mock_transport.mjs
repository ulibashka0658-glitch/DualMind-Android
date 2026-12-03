import { readBoundedResponseStream } from "../../context/language-model/bounded-response-stream.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { readMockStream } from "./chatgpt_plan_mock_transport.mjs";

async function withMock(handler, run, expectedCalls = 1) {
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
    assert.equal(calls, expectedCalls, "no retry or redirect");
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
  await withMock(stall, async ({ port, closed }) => {
    const controller = new AbortController();
    let received;
    const accepted = new Promise((resolve) => { received = resolve; });
    const result = readMockStream({
      port, signal: controller.signal, timeoutMs: 2000, onAcceptedChunk: received,
    });
    const check = assert.rejects(result, /request cancelled/);
    await accepted;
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
    assert.equal(new TextDecoder().decode(await readMockStream({ port })), "data: ответ\n\n");
  });
});


test("pre-cancelled signal sends no request", { timeout: 5000 }, async () => {
  const controller = new AbortController();
  controller.abort();
  await withMock(stall, async ({ port }) => {
    await assert.rejects(readMockStream({ port, signal: controller.signal }), /request cancelled/);
  }, 0);
});

test("wrong content type is rejected", { timeout: 5000 }, async () => {
  await withMock((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end("{}");
  }, async ({ port }) => {
    await assert.rejects(readMockStream({ port }), /expected event stream/);
  });
});

test("wire limit rejects output larger than 512 KiB", { timeout: 5000 }, async () => {
  await withMock((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(Buffer.alloc(512 * 1024 + 1));
  }, async ({ port }) => {
    await assert.rejects(readMockStream({ port }), /byte limit exceeded/);
  });
});

test("deadline stops waiting for an adapter that ignores the signal", { timeout: 5000 }, async () => {
  let complete;
  let cancelled = 0;
  let started = 0;
  const adapter = () => {
    started++;
    return new Promise((resolve) => { complete = resolve; });
  };
  await assert.rejects(readBoundedResponseStream(adapter, { timeoutMs: 40, wireLimit: 256 }),
    /deadline exceeded/);
  assert.equal(started, 1);
  complete(new Response(new ReadableStream({ cancel() { cancelled++; } }), { status: 200 }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, 1, "late response body is cancelled");
});

test("cancel stops waiting for a stalled reader and requests body cancellation", { timeout: 5000 }, async () => {
  let cancelled = 0;
  const controller = new AbortController();
  const stream = new ReadableStream({
    start(writer) { writer.enqueue(Uint8Array.of(1)); },
    cancel() { cancelled++; },
  });
  const adapter = async () => new Response(stream, {
    headers: { "content-type": "text/event-stream" },
  });
  await assert.rejects(readBoundedResponseStream(adapter, {
    timeoutMs: 1000, wireLimit: 256, signal: controller.signal,
    onAcceptedChunk() { setImmediate(() => controller.abort()); },
  }), /request cancelled/);
  assert.equal(cancelled, 1);
  assert.equal(stream.locked, false);
});

test("wrong HTTP status cancels the unread response body", { timeout: 5000 }, async () => {
  let cancelled = 0;
  const adapter = async () => new Response(new ReadableStream({
    cancel() { cancelled++; },
  }), { status: 429 });
  await assert.rejects(readBoundedResponseStream(adapter, { timeoutMs: 1000, wireLimit: 256 }),
    /HTTP status 429/);
  assert.equal(cancelled, 1);
});

test("failed releaseLock does not mask the read failure", async () => {
  const readFailure = new Error("original read failure");
  const adapter = async () => ({
    ok: true,
    headers: new Headers({ "content-type": "text/event-stream" }),
    body: { getReader: () => ({
      read: async () => { throw readFailure; },
      cancel: async () => {},
      releaseLock() { throw new Error("cleanup failed"); },
    }) },
  });
  await assert.rejects(readBoundedResponseStream(adapter, { timeoutMs: 1000, wireLimit: 256 }),
    (error) => error === readFailure);
});
