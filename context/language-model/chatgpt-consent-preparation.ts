import { prepareBoundChatGptPlanAttempt } from "./chatgpt-oauth-bound-attempt";
import { isChatGptPlanHostId } from "./chatgpt-plan-host-id";

type BoundArgs = Parameters<typeof prepareBoundChatGptPlanAttempt>[0];
export type ChatGptConsentPreparation = Omit<BoundArgs, "hostId"> & {
  // A local UI guard, not OAuth authorization. Only an explicit foreground action may set it.
  userInitiated: boolean;
};

const STORAGE_DEADLINE_MS = 10_000;

/** Takes ownership of a listener. Does not launch a browser, make requests or sign in. */
export async function prepareUserInitiatedChatGptConsent(
  request: ChatGptConsentPreparation,
  loadHostId: () => Promise<string>,
) {
  const { listener, signal, client, crypto, now, userInitiated } = request;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    if (userInitiated !== true || signal.aborted || listener.address !== "127.0.0.1") throw new Error();
    const port = listener.port;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error();
    const cutoff = now() + STORAGE_DEADLINE_MS;
    const canceled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("ChatGPT consent preparation stopped"));
      signal.addEventListener("abort", onAbort, { once: true });
      timeout = setTimeout(onAbort, STORAGE_DEADLINE_MS);
    });
    const load = Promise.resolve().then(() => {
      if (signal.aborted || now() >= cutoff) throw new Error();
      return loadHostId();
    });
    const hostId = await Promise.race([load, canceled]);
    if (signal.aborted || now() >= cutoff || !isChatGptPlanHostId(hostId) ||
        listener.address !== "127.0.0.1" || listener.port !== port) throw new Error();
    // The bound attempt owns listener cleanup from here, including on failure.
    const boundListener = { address: "127.0.0.1" as const, port, close: () => listener.close() };
    return prepareBoundChatGptPlanAttempt({ listener: boundListener, signal, client, crypto, now, hostId });
  } catch {
    try { listener.close(); } catch { /* Do not expose native error details. */ }
    throw new Error("ChatGPT consent could not be prepared");
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
