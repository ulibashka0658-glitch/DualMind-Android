import { readBoundedResponseStream, type BoundedStreamResponse } from "./bounded-response-stream";
import { readCompletedChatGptPlanText } from "./chatgpt-plan-response-text";

/** Internal, text-only client boundary. Its caller owns the connection and permissions. */
export async function collectChatGptPlanTextResponse(
  open: (signal: AbortSignal) => Promise<BoundedStreamResponse>,
  signal: AbortSignal,
): Promise<string> {
  try {
    const bytes = await readBoundedResponseStream(open, {
      signal, timeoutMs: 60_000, wireLimit: 512 * 1024,
    });
    if (signal.aborted) throw new Error();
    return readCompletedChatGptPlanText(bytes);
  } catch {
    // Don't expose the transport's URL, payload, headers or underlying exception.
    throw new Error(signal.aborted ? "ChatGPT text request cancelled" : "ChatGPT text response unavailable");
  }
}
