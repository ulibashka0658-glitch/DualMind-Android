import { createLazyMinimalStatusSession } from "./dualmind-minimal-status-session";

export const MAX_STATUS_FRAME_BYTES = 160;

/**
 * Local byte-framing adapter for an already delimited frame.
 * Not authentication, a rate limiter, or a socket API. No caller receives a session grant here.
 */
export function createStatusByteSession(readReady: () => boolean) {
  const receive = createLazyMinimalStatusSession(readReady);
  return (chunks: Iterable<Uint8Array>): ReturnType<typeof receive> => receive(() => {
    const bytes = new Uint8Array(MAX_STATUS_FRAME_BYTES);
    let used = 0;
    for (const chunk of chunks) {
      if (!(chunk instanceof Uint8Array) || chunk.length === 0 || chunk.length > bytes.length - used) return null;
      bytes.set(chunk, used);
      used += chunk.length;
    }
    if (used === 0) return null;
    for (let i = 0; i < used; i++) {
      if (bytes[i] > 127) return null;
    }
    return String.fromCharCode(...bytes.subarray(0, used));
  });
}
