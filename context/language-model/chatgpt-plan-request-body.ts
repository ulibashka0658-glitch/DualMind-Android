// Text-only HTTP preview contract. No login, tokens, persistence or network.
const DIRECT_SCOPE = "chatgpt.tokens.use.direct";
const MAX_MESSAGES = 8;
const MAX_CONTEXT_BYTES = 16_384;
type PlanText = { role: "user" | "assistant"; content: string };

export function isChatGptPlanModelSlug(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    !/[^A-Za-z0-9._:-]/.test(value);
}

export function buildChatGptPlanRequestBody(args: {
  model: string;
  messages: readonly PlanText[];
  grantedScopes: readonly string[];
  // A local time/byte cutoff does not cap server generation. Fail closed by default.
  requireServerOutputCap?: boolean;
}): string {
  const { model, messages, grantedScopes, requireServerOutputCap } = args;
  if (!Array.isArray(grantedScopes) || !grantedScopes.includes(DIRECT_SCOPE)) {
    throw new Error("ChatGPT plan scope unavailable");
  }
  if (requireServerOutputCap !== false) throw new Error("ChatGPT plan does not enforce a server output cap");
  if (!isChatGptPlanModelSlug(model)) {
    throw new Error("Invalid ChatGPT plan model");
  }
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES) {
    throw new Error("Invalid ChatGPT plan text context");
  }

  const encoder = new TextEncoder();
  const input: PlanText[] = [];
  let remaining = MAX_CONTEXT_BYTES;
  for (const message of messages) {
    const { role, content } = message ?? {};
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || content.length === 0) {
      throw new Error("Invalid ChatGPT plan text context");
    }
    if (content.length > remaining || (remaining -= encoder.encode(content).length) < 0) {
      throw new Error("ChatGPT plan context byte limit exceeded");
    }
    input.push({ role, content });
  }
  if (input[input.length - 1].role !== "user") throw new Error("ChatGPT plan context must end with user text");
  return JSON.stringify({ model, store: false, stream: true, input });
}
