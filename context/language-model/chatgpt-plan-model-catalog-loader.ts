import { readBoundedResponseStream, type BoundedStreamResponse } from "./bounded-response-stream";
import { parseChatGptPlanModelCatalog, type ChatGptPlanModel } from "./chatgpt-plan-model-catalog";
import { requireChatGptPlanTextRuntime } from "./chatgpt-plan-text-runtime";

type CatalogTransport = (signal: AbortSignal) => Promise<BoundedStreamResponse>;
export const CHATGPT_PLAN_CATALOG_TIMEOUT_MS = 15_000;
const LIMIT_BYTES = 64 * 1024;

/** Lifetime owned by the account picker. No endpoint, credentials, cache or retries. */
export function createChatGptPlanModelCatalogLoader() {
  let active: AbortController | null = null;
  const invalidate = () => {
    const previous = active;
    active = null;
    previous?.abort();
  };
  return {
    // Call before changing the selected account or unmounting its model picker.
    invalidate,
    async load(open: CatalogTransport, signal?: AbortSignal): Promise<ChatGptPlanModel[]> {
      if (signal?.aborted) throw new Error("ChatGPT model catalog cancelled");
      const previous = active;
      const request = new AbortController();
      active = request;
      const abort = () => request.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const stale = () => request.signal.aborted || active !== request;
      try {
        // Abort listeners can synchronously start a newer request.
        previous?.abort();
        if (stale()) throw new Error();
        requireChatGptPlanTextRuntime();
        const bytes = await readBoundedResponseStream(open, {
          timeoutMs: CHATGPT_PLAN_CATALOG_TIMEOUT_MS, wireLimit: LIMIT_BYTES,
          signal: request.signal, expectedContentType: "application/json",
        });
        if (stale()) throw new Error();
        const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        return parseChatGptPlanModelCatalog(json);
      } catch {
        throw new Error(stale() ? "ChatGPT model catalog cancelled" : "ChatGPT model catalog unavailable");
      } finally {
        if (active === request) active = null;
        signal?.removeEventListener("abort", abort);
      }
    },
  };
}
