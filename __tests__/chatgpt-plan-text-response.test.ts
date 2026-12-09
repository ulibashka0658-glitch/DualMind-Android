import { collectChatGptPlanTextResponse } from "../context/language-model/chatgpt-plan-text-response";

const text = "Привет 🌿";
const part = "data: " + JSON.stringify({
  type: "response.output_text.delta", sequence_number: 1, item_id: "msg_local",
  output_index: 0, content_index: 0, delta: text,
}) + "\n\n";
const done = "data: " + JSON.stringify({
  type: "response.completed", sequence_number: 2, response: {
    status: "completed", output: [{ id: "msg_local", type: "message", role: "assistant", status: "completed",
      content: [{ type: "output_text", text }] }],
  },
}) + "\n\n";
const encoder = new TextEncoder();
const headers = { "content-type": "text/event-stream; charset=utf-8" };
const signal = () => new AbortController().signal;

test("collects a complete response whose UTF-8 bytes arrive separately", async () => {
  const bytes = encoder.encode(part + done);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i++) controller.enqueue(bytes.subarray(i, i + 1));
      controller.close();
    },
  });
  const result = await collectChatGptPlanTextResponse(async () => new Response(body, { headers }), signal());
  expect(result).toBe(text);
  expect(body.locked).toBe(false);
});

test("rejects clean EOF without completion and unrelated content types", async () => {
  await expect(collectChatGptPlanTextResponse(async () => new Response(part, { headers }), signal()))
    .rejects.toThrow("ChatGPT text response unavailable");
  await expect(collectChatGptPlanTextResponse(async () => new Response(part + done), signal()))
    .rejects.toThrow("ChatGPT text response unavailable");
});

test("does not open a cancelled request and does not expose a failed transport's error", async () => {
  const controller = new AbortController();
  controller.abort();
  let opens = 0;
  const open = async () => { opens++; throw new Error("transport-private"); };
  await expect(collectChatGptPlanTextResponse(open, controller.signal)).rejects.toThrow("ChatGPT text request cancelled");
  expect(opens).toBe(0);
  await expect(collectChatGptPlanTextResponse(open, signal())).rejects.toThrow(/^ChatGPT text response unavailable$/);
});

test("cancels a partially read stream and releases its reader", async () => {
  const controller = new AbortController();
  let sent = false;
  let cancelled = 0;
  let sawPull!: () => void;
  const blocked = new Promise<void>(resolve => { sawPull = resolve; });
  const body = new ReadableStream<Uint8Array>({
    pull(stream) {
      if (!sent) { sent = true; stream.enqueue(encoder.encode(part)); return; }
      sawPull();
      return new Promise<void>(() => {});
    },
    cancel() { cancelled++; },
  });
  const result = collectChatGptPlanTextResponse(async () => new Response(body, { headers }), controller.signal);
  await blocked;
  controller.abort();
  await expect(result).rejects.toThrow("ChatGPT text request cancelled");
  expect(cancelled).toBe(1);
  expect(body.locked).toBe(false);
});
