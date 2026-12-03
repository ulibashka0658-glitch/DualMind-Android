import { readBoundedResponseStream } from "../../context/language-model/bounded-response-stream.ts";

// Test-only transport. Its destination is loopback-only, without credentials.
export function readMockStream({ port, timeoutMs = 1000, signal, onAcceptedChunk }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) {
    throw new RangeError("Invalid mock transport options");
  }
  return readBoundedResponseStream((requestSignal) => fetch(
    "http://127.0.0.1:" + port + "/v1/responses",
    {
      method: "POST",
      body: '{"stream":true,"store":false}',
      headers: { "content-type": "application/json" },
      redirect: "error",
      signal: requestSignal,
    },
  ), { timeoutMs, wireLimit: 512 * 1024, signal, onAcceptedChunk });
}
