import { prepareUserInitiatedChatGptConsent, type ChatGptConsentPreparation } from "./chatgpt-consent-preparation";

type Bind = (signal: AbortSignal) =>
  Promise<Omit<ChatGptConsentPreparation, "signal" | "userInitiated">>;

/** Prepare only. A future screen must supply focus/app state and a bounded binder.
 * This controller does not open a browser, make a request, or exchange a token.
 * An external browser handoff needs its own explicit lifecycle, not setForeground.
 */
export function createForegroundChatGptConsent(bind: Bind, loadHostId: () => Promise<string>) {
  let foreground = false;
  let current: { owner: AbortController; ready: boolean } | undefined;

  function cancel() {
    const attempt = current;
    if (!attempt) return;
    attempt.owner.abort();
    // An unsettled bind still owns its reservation and must close any late listener.
    if (attempt.ready && current === attempt) current = undefined;
  }

  return {
    setForeground(next: boolean) {
      foreground = next;
      if (!next) cancel();
    },
    cancel,
    async beginFromPress() {
      if (!foreground || current) return;
      const attempt = { owner: new AbortController(), ready: false };
      current = attempt;
      const signal = attempt.owner.signal;
      try {
        const bound = await bind(signal);
        if (signal.aborted || !foreground) {
          try { bound.listener.close(); } catch { /* No native details exposed. */ }
          return;
        }
        // Preparation owns cleanup from this point.
        const prepared = await prepareUserInitiatedChatGptConsent({
          ...bound, signal, userInitiated: true,
        }, loadHostId);
        if (signal.aborted || !foreground) {
          prepared.cancel();
          return;
        }
        attempt.ready = true;
        return {
          ...prepared,
          cancel() {
            if (current === attempt) cancel();
            else prepared.cancel();
          },
        };
      } catch {
        if (!signal.aborted) throw new Error("ChatGPT consent could not be prepared");
      } finally {
        if (!attempt.ready && current === attempt) current = undefined;
      }
    },
  };
}
