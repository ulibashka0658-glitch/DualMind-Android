export type LoopbackCallbackQaBridge = {
  reserveCallbackCheck?(): Promise<unknown>;
  runCallbackCheck?(id: string): Promise<unknown>;
  cancelCallbackCheck?(id: string): Promise<unknown>;
};
type Outcome = "passed" | "failed" | "unavailable";

/** Opaque QA IDs are only used to cancel the same native attempt. */
export async function runLoopbackCallbackQaCheck(
  enabled: boolean,
  live: () => boolean,
  getBridge: () => LoopbackCallbackQaBridge | null,
  signal: AbortSignal,
): Promise<Outcome | null> {
  const available = () => live() && !signal.aborted;
  if (!enabled || !available()) return null;
  let outcome: Outcome;
  let cancel: (() => void) | undefined;
  try {
    const bridge = getBridge();
    if (typeof bridge?.reserveCallbackCheck !== "function" ||
        typeof bridge.runCallbackCheck !== "function" ||
        typeof bridge.cancelCallbackCheck !== "function") return available() ? "unavailable" : null;
    const run = bridge.runCallbackCheck.bind(bridge);
    const stop = bridge.cancelCallbackCheck.bind(bridge);
    const id = await bridge.reserveCallbackCheck();
    if (typeof id !== "string" || id.length !== 36 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
      return available() ? "failed" : null;
    }
    let canceled = false;
    cancel = () => {
      if (canceled) return;
      canceled = true;
      // Native cancellation is best effort; never surface stale data or bridge errors.
      try { void Promise.resolve(stop(id)).catch(() => undefined); } catch { /* Native bridge unavailable. */ }
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (!available()) { cancel(); return null; }
    outcome = await run(id) === true ? "passed" : "failed";
  } catch {
    cancel?.();
    outcome = "failed";
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
  if (!available()) { cancel?.(); return null; }
  return outcome;
}
