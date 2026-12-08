export type LoopbackCallbackQaBridge = { checkCallback?(): Promise<unknown> };
type Outcome = "passed" | "failed" | "unavailable";

/** The QA bridge returns only a Boolean; do not surface errors or any native payload. */
export async function runLoopbackCallbackQaCheck(
  enabled: boolean,
  live: () => boolean,
  getBridge: () => LoopbackCallbackQaBridge | null,
): Promise<Outcome | null> {
  if (!enabled || !live()) return null;
  let outcome: Outcome;
  try {
    const bridge = getBridge();
    outcome = typeof bridge?.checkCallback !== "function" ? "unavailable"
      : await bridge.checkCallback() === true ? "passed" : "failed";
  } catch {
    outcome = "failed";
  }
  return live() ? outcome : null;
}
