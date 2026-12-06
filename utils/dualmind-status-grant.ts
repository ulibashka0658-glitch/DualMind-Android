import { createStatusAccessSession } from "./dualmind-status-access-session";

const MAX_GRANT_MS = 60_000;

/**
 * One in-memory status approval. Only a trusted owner flow may create it.
 * The peer is an opaque local object, not a string or token from the wire.
 * This module neither verifies identity nor persists or issues real approvals.
 */
export function createSingleUseStatusGrant(peer: object, readElapsedMs: () => number, ttlMs: number) {
  let revoked = !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_GRANT_MS;
  let opened = false;
  let checking = false;
  let last: number | undefined;
  const revoke = () => { revoked = true; };
  const time = (): number | undefined => {
    if (revoked || checking) return undefined;
    checking = true;
    try {
      const now = readElapsedMs();
      if (revoked || !Number.isFinite(now) || now < 0 || (last !== undefined && now < last)) {
        revoke();
        return undefined;
      }
      last = now;
      return now;
    } catch {
      revoke();
      return undefined;
    } finally { checking = false; }
  };
  const start = time();
  const live = (): boolean => {
    if (start === undefined) return false;
    const now = time();
    if (now === undefined) return false;
    if (now - start >= ttlMs) {
      revoke();
      return false;
    }
    return true;
  };

  return {
    revoke,
    open(candidate: object, readReady: () => boolean) {
      if (candidate !== peer || opened || !live()) return null;
      opened = true;
      return { receive: createStatusAccessSession(live, readReady), close: revoke };
    },
  };
}
