/**
 * In-process only. Never mount directly on a network listener.
 * A future transport must cap raw bytes before decoding and bound session creation.
 * No raw status, diagnostics, model/task readers or mutation handlers are accepted.
 */
export const MINIMAL_STATUS_REQUEST_LIMIT = 16;
export const MINIMAL_STATUS_ATTEMPT_LIMIT = 24;
const MAX_FRAME_LENGTH = 160;

type StatusReply =
  | { id: string; ok: true; data: { protocolVersion: 1; ready: boolean } }
  | { id: string | null; ok: false; error: "invalid_request" | "duplicate_request" | "session_limit" | "status_unavailable" | "frame_busy" };

export function createMinimalStatusSession(readReady: () => boolean) {
  const receive = createLazyMinimalStatusSession(readReady);
  return (frame: unknown): StatusReply => receive(() => frame);
}

/** Reserve the attempt before asking the local adapter to read a frame. */
export function createLazyMinimalStatusSession(readReady: () => boolean) {
  const claimed = new Set<string>();
  let attempts = 0;
  let readingFrame = false;
  const invalid = (): StatusReply => ({ id: null, ok: false, error: "invalid_request" });

  return (readFrame: () => unknown): StatusReply => {
    if (attempts >= MINIMAL_STATUS_ATTEMPT_LIMIT) return { id: null, ok: false, error: "session_limit" };
    attempts += 1;
    if (readingFrame) return { id: null, ok: false, error: "frame_busy" };
    let frame: unknown;
    readingFrame = true;
    try {
      frame = readFrame();
    } catch {
      return invalid();
    } finally {
      readingFrame = false;
    }
    if (typeof frame !== "string" || frame.length > MAX_FRAME_LENGTH) return invalid();

    // Require one canonical ASCII frame: fixed keys/order, no whitespace or escape variants.
    // Compare the entire match because JS's $ can also match before a trailing newline.
    const match = /^\{"version":1,"id":"([a-zA-Z0-9_-]{8,40})","action":"status\.read"\}$/.exec(frame);
    if (!match || match[0] !== frame) return invalid();
    const id = match[1];

    if (claimed.has(id)) return { id, ok: false, error: "duplicate_request" };
    if (claimed.size >= MINIMAL_STATUS_REQUEST_LIMIT) return { id, ok: false, error: "session_limit" };
    // Claim before reading, so even a reentrant caller cannot read twice for this ID.
    claimed.add(id);
    try {
      const ready = readReady();
      if (typeof ready === "boolean") return { id, ok: true, data: { protocolVersion: 1, ready } };
    } catch {
      // Neither exception text nor an unexpected reader value is sent to the caller.
    }
    return { id, ok: false, error: "status_unavailable" };
  };
}
