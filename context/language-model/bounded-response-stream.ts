// The caller stops waiting on abort even if the HTTP adapter ignores its signal.
// Native connection closure still depends on that adapter implementing cancellation.
type ByteReader = Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel" | "releaseLock">;
type ByteBody = {
  getReader(): ByteReader;
  cancel(): Promise<void>;
};

/** Minimal readable response needed by the collector, not a browser Response. */
export type BoundedStreamResponse = {
  ok: boolean;
  status: number;
  headers: Pick<Headers, "get">;
  body: ByteBody | null;
};

type StreamOptions = {
  timeoutMs: number;
  wireLimit: number;
  signal?: AbortSignal;
  onAcceptedChunk?: () => void;
  expectedContentType?: "text/event-stream" | "application/json";
};

export async function readBoundedResponseStream(
  open: (signal: AbortSignal) => Promise<BoundedStreamResponse>,
  { timeoutMs, wireLimit, signal, onAcceptedChunk, expectedContentType = "text/event-stream" }: StreamOptions,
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
  const untilStopped = <T>(operation: Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const onStop = () => reject(stopped ?? new Error("request stopped"));
      const unsubscribe = () => controller.signal.removeEventListener("abort", onStop);
      if (stopped) onStop();
      else controller.signal.addEventListener("abort", onStop, { once: true });
      operation.then(
        (result) => { unsubscribe(); resolve(result); },
        (error) => { unsubscribe(); reject(error); },
      );
    });
  const discard = (cancel: () => Promise<void>) => {
    try {
      void cancel().catch(() => undefined);
    } catch {
      // Cleanup must not mask the error that ended the request.
    }
  };
  const opened: { body?: ByteBody | null } = {};
  let reader: ByteReader | undefined;
  try {
    if (stopped) throw stopped;
    const response = await untilStopped(open(controller.signal).then((result) => {
      const responseBody = result.body;
      if (stopped) {
        if (responseBody) discard(() => responseBody.cancel());
        throw stopped;
      }
      opened.body = responseBody;
      return result;
    }));
    if (stopped) throw stopped;
    if (!response.ok) throw new Error("HTTP status " + response.status);
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type !== expectedContentType || !response.body) {
      throw new Error("unexpected response content type or missing body");
    }
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await untilStopped(reader.read());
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
    if (reader) {
      const activeReader = reader;
      discard(() => activeReader.cancel());
      try {
        activeReader.releaseLock();
      } catch {
        // Do not replace the original transport failure with a cleanup error.
      }
    } else if (opened.body) {
      const unusedBody = opened.body;
      discard(() => unusedBody.cancel());
    }
  }
}
