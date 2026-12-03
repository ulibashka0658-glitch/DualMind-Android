// Test-only transport. It cannot reach OpenAI or carry an authorization header.
const MAX_WIRE_BYTES = 512 * 1024;

export async function readMockStream({ port, timeoutMs = 1000, signal }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) {
    throw new RangeError("Invalid mock transport options");
  }
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("mock request cancelled"));
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error("mock request deadline exceeded")), timeoutMs,
  );
  let reader;
  try {
    controller.signal.throwIfAborted();
    const response = await fetch("http://127.0.0.1:" + port + "/v1/responses", {
      method: "POST",
      body: '{"stream":true,"store":false}',
      headers: { "content-type": "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("mock HTTP status " + response.status);
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim();
    if (type !== "text/event-stream" || !response.body) {
      throw new Error("expected event stream");
    }
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      controller.signal.throwIfAborted();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > MAX_WIRE_BYTES) throw new Error("mock stream byte limit exceeded");
      chunks.push(value);
    }
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
    reader?.releaseLock();
  }
}
