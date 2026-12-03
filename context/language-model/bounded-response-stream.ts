// Shared stream lifecycle. Callers must pass this signal to their HTTP client.
type StreamOptions = {
  timeoutMs: number;
  wireLimit: number;
  signal?: AbortSignal;
  onAcceptedChunk?: () => void;
};

export async function readBoundedResponseStream(
  open: (signal: AbortSignal) => Promise<Response>,
  { timeoutMs, wireLimit, signal, onAcceptedChunk }: StreamOptions,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180_000 ||
      !Number.isSafeInteger(wireLimit) || wireLimit < 1 || wireLimit > 512 * 1024) {
    throw new RangeError("Invalid stream limits");
  }
  const controller = new AbortController();
  let stopped: Error | undefined;
  const abort = (error: Error) => {
    if (stopped) return;
    stopped = error;
    controller.abort();
  };
  const cancel = () => abort(new Error("request cancelled"));
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => abort(new Error("request deadline exceeded")), timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    if (stopped) throw stopped;
    const response = await open(controller.signal);
    if (stopped) throw stopped;
    if (!response.ok) throw new Error("HTTP status " + response.status);
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type !== "text/event-stream" || !response.body) {
      throw new Error("expected event stream");
    }
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (stopped) throw stopped;
      if (done) {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return bytes;
      }
      size += value.byteLength;
      if (size > wireLimit) throw new Error("stream byte limit exceeded");
      chunks.push(value);
      onAcceptedChunk?.();
    }
  } catch (error) {
    throw stopped ?? error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
    reader?.releaseLock();
  }
}
