// Text-only first milestone. This parser does not perform I/O or publish draft text.
const MAX_WIRE_BYTES = 512 * 1024;
const MAX_TEXT_BYTES = 16_384;
const invalid = () => new Error("ChatGPT did not return a complete text response");
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function readCompletedChatGptPlanText(bytes: Uint8Array): string {
  if (!bytes.length || bytes.length > MAX_WIRE_BYTES) throw invalid();
  let wire: string;
  try { wire = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw invalid(); }

  const encoder = new TextEncoder();
  const parts: string[] = [];
  let size = 0, sequence = -1;
  let itemId: string | undefined;
  let event: string | undefined;
  let data: string[] = [];
  // Omit the final split sentinel: a frame needs an actual blank line, not merely EOF.
  for (const raw of wire.split("\n").slice(0, -1)) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("data:")) { data.push(line.slice(5).replace(/^ /, "")); continue; }
    if (line.startsWith("event:")) { event = line.slice(6).replace(/^ /, ""); continue; }
    if (line) continue;
    if (!data.length) { event = undefined; continue; }

    let payload: Record<string, unknown> | undefined;
    try { payload = object(JSON.parse(data.join("\n"))); } catch { throw invalid(); }
    const kind = payload?.type;
    if (!payload || typeof kind !== "string" || (event !== undefined && event !== kind)) throw invalid();
    event = undefined;
    data = [];

    if (["error", "response.failed", "response.incomplete", "response.cancelled",
         "response.refusal.delta", "response.refusal.done"].includes(kind)) throw invalid();
    if (kind !== "response.output_text.delta" && kind !== "response.completed") continue;
    const next = payload.sequence_number;
    if (typeof next !== "number" || !Number.isSafeInteger(next) || next <= sequence) throw invalid();
    sequence = next;

    if (kind === "response.output_text.delta") {
      const { item_id, output_index, content_index, delta } = payload;
      if (typeof item_id !== "string" || !item_id || (itemId && item_id !== itemId) ||
          output_index !== 0 || content_index !== 0 || typeof delta !== "string") throw invalid();
      itemId = item_id;
      size += encoder.encode(delta).length;
      if (size > MAX_TEXT_BYTES) throw invalid();
      parts.push(delta);
      continue;
    }

    const response = object(payload.response);
    if (response?.status !== "completed" || !Array.isArray(response.output) || response.output.length !== 1) throw invalid();
    const message = object(response.output[0]);
    if (message?.type !== "message" || message.role !== "assistant" || message.status !== "completed" ||
        message.id !== itemId || !Array.isArray(message.content) || message.content.length !== 1) throw invalid();
    const content = object(message.content[0]);
    const text = parts.join("");
    if (!text || content?.type !== "output_text" || content.text !== text) throw invalid();
    return text;
  }
  throw invalid();
}
