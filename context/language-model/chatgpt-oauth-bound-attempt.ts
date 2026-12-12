import { createChatGptOAuthAttempt } from "./chatgpt-oauth-attempt";
import { prepareChatGptPlanAuthorization } from "./chatgpt-oauth-authorization-request";

type Manager = ReturnType<typeof createChatGptOAuthAttempt>;
type BoundListener = {
  readonly address: "127.0.0.1";
  readonly port: number;
  // Stop accepting connections synchronously. The adapter owns socket cleanup.
  close(): void;
};
const MAX_WAIT_MS = 180_000;

/** Owns an already-bound callback listener; does not launch a browser or exchange tokens. */
export async function prepareBoundChatGptPlanAttempt(args: {
  listener: BoundListener;
  client: Parameters<Manager["begin"]>[1];
  hostId: string;
  signal: AbortSignal;
  crypto: Parameters<typeof createChatGptOAuthAttempt>[0];
  now: () => number;
}) {
  const { listener, client, hostId, signal, crypto, now } = args;
  const manager = createChatGptOAuthAttempt(crypto, now);
  let live = true;
  let rejectPreparation: ((reason: Error) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closeListener = () => {
    if (!live) return;
    live = false;
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    listener.close();
  };
  const cancel = () => {
    manager.cancel();
    rejectPreparation?.(new Error("ChatGPT sign-in canceled"));
    rejectPreparation = undefined;
    try { closeListener(); } catch { /* Do not leak listener internals. */ }
  };
  try {
    const cutoff = now() + MAX_WAIT_MS;
    if (signal.aborted || listener.address !== "127.0.0.1") {
      throw new Error("ChatGPT callback listener not available");
    }
    signal.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(cancel, MAX_WAIT_MS);
    const aborted = new Promise<never>((_, reject) => { rejectPreparation = reject; });
    const attempt = await Promise.race([manager.begin(listener.port, client), aborted]);
    rejectPreparation = undefined;
    const ensureLive = () => {
      if (live && (signal.aborted || now() >= cutoff)) cancel();
      if (!live) throw new Error("ChatGPT sign-in attempt is no longer active");
    };
    ensureLive();
    return {
      authorizationUrl: prepareChatGptPlanAuthorization(attempt, hostId),
      cancel,
      completeForExchange(callbackUrl: string) {
        ensureLive();
        const completed = manager.completeForExchange(callbackUrl);
        // Bad callbacks never consume the attempt; success or denial stops the listener.
        try { closeListener(); } catch {
          cancel();
          throw new Error("ChatGPT callback listener could not be closed");
        }
        return {
          ...completed,
          abortSignals: [...completed.abortSignals, signal],
          isCurrent: () => !signal.aborted && completed.isCurrent(),
        };
      },
    };
  } catch {
    cancel();
    throw new Error("ChatGPT sign-in attempt could not be prepared");
  }
}
