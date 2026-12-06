/**
 * In-process only. Never mount directly on a network listener.
 * No raw status, diagnostics, model/task readers or mutation handlers are accepted.
 */
export const MINIMAL_STATUS_REQUEST_LIMIT = 16;
const MAX_FRAME_LENGTH = 160;

type StatusReply =
  | { id: string; ok: true; data: { protocolVersion: 1; ready: boolean } }
  | { id: string | null; ok: false; error: "invalid_request" | "duplicate_request" | "session_limit" | "status_unavailable" };

export function createMinimalStatusSession(readReady: () => boolean) {
  const claimed = new Set<string>();
  const invalid = (): StatusReply => ({ id: null, ok: false, error: "invalid_request" });

  return (frame: unknown): StatusReply => {
    if (typeof frame !== "string" || frame.length > MAX_FRAME_LENGTH) return invalid();
    let value: unknown;
    try {
      value = JSON.parse(frame);
    } catch {
      return invalid();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const { version, id, action } = value as Record<string, unknown>;
    if (Object.keys(value).length !== 3 || version !== 1 || action !== "status.read" ||
        typeof id !== "string" || !/^[a-zA-Z0-9_-]{8,40}$/.test(id)) return invalid();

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
