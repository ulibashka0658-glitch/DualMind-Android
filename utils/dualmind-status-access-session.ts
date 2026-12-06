import { createStatusByteSession } from "./dualmind-status-byte-session";

type Denied = { id: null; ok: false; error: "access_denied" };

/**
 * Local policy gate. The caller supplies the current grant decision, not a peer's claim.
 * This module does not authenticate a peer, create a grant or run a network listener.
 */
export function createStatusAccessSession(isGranted: () => boolean, readReady: () => boolean) {
  const permitted = (): boolean => {
    try {
      return isGranted() === true;
    } catch {
      return false;
    }
  };
  const denied = (): Denied => ({ id: null, ok: false, error: "access_denied" });
  let active = false;
  let deniedDuringRead = false;
  const receive = createStatusByteSession(() => {
    if (!permitted()) {
      deniedDuringRead = true;
      throw new Error("access_denied");
    }
    return readReady();
  });
  return (chunks: Iterable<Uint8Array>): ReturnType<typeof receive> | Denied => {
    if (active) return denied();
    active = true;
    deniedDuringRead = false;
    try {
      if (!permitted()) return denied();
      const result = receive(chunks);
      // The readiness reader can revoke a grant before it returns. Do not expose the ID in that case.
      return deniedDuringRead || !permitted() ? denied() : result;
    } finally {
      active = false;
    }
  };
}
