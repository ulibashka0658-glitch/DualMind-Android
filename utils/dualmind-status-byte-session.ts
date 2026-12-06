import { createMinimalStatusSession } from "./dualmind-minimal-status-session";

export const MAX_STATUS_FRAME_BYTES = 160;

/**
 * Local byte-framing adapter for an already delimited frame.
 * Not authentication, a rate limiter, or a socket API. No caller receives a session grant here.
 */
export function createStatusByteSession(readReady: () => boolean) {
  const receive = createMinimalStatusSession(readReady);
  return (chunks: Iterable<Uint8Array>): ReturnType<typeof receive> => {
    const bytes = new Uint8Array(MAX_STATUS_FRAME_BYTES);
    let used = 0;
    try {
      for (const chunk of chunks) {
        if (!(chunk instanceof Uint8Array) || chunk.length === 0 || chunk.length > bytes.length - used) {
          throw new Error("invalid_chunk");
        }
        bytes.set(chunk, used);
        used += chunk.length;
      }
    } catch {
      return receive(null);
    }
    if (used === 0) return receive(null);
    for (let i = 0; i < used; i++) {
      if (bytes[i] > 127) return receive(null);
    }
    return receive(String.fromCharCode(...bytes.subarray(0, used)));
  };
}
