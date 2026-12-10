import type { BoundedStreamResponse } from "./bounded-response-stream";
import { buildChatGptPlanRequestBody } from "./chatgpt-plan-request-body";
import { collectChatGptPlanTextResponse } from "./chatgpt-plan-text-response";
import { requireChatGptPlanTextRuntime } from "./chatgpt-plan-text-runtime";

type TextTurnInput = Parameters<typeof buildChatGptPlanRequestBody>[0];
type TextTurnTransport = (body: string, signal: AbortSignal) => Promise<BoundedStreamResponse>;

/**
 * One bounded text exchange. The caller must enforce consent and supply an
 * authorized transport. This module owns no endpoint, credentials or retries.
 */
export async function exchangeChatGptPlanTextTurn(
  input: TextTurnInput,
  send: TextTurnTransport,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw new Error("ChatGPT text request cancelled");
  requireChatGptPlanTextRuntime();
  const body = buildChatGptPlanRequestBody(input);
  return collectChatGptPlanTextResponse(innerSignal => send(body, innerSignal), signal);
}
