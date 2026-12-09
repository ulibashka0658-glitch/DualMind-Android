import { readCompletedChatGptPlanText } from "../context/language-model/chatgpt-plan-response-text";

const encoder = new TextEncoder();
const delta = (text: string, sequence = 1, id = "msg_test") => ({
  type: "response.output_text.delta", sequence_number: sequence, item_id: id,
  output_index: 0, content_index: 0, delta: text,
});
const complete = (text: string, sequence = 2, id = "msg_test") => ({
  type: "response.completed", sequence_number: sequence, response: {
    status: "completed", output: [{ type: "message", status: "completed", id, role: "assistant",
      content: [{ type: "output_text", text }] }],
  },
});
const frame = (value: { type: string }) => "event: " + value.type + "\r\ndata: " + JSON.stringify(value) + "\r\n\r\n";
const parse = (...frames: { type: string }[]) => readCompletedChatGptPlanText(encoder.encode(frames.map(frame).join("")));

test("returns only text confirmed by a completed event", () => {
  expect(parse(delta("Привет"), delta(" 🌿", 2), complete("Привет 🌿", 3))).toBe("Привет 🌿");
});
test("rejects clean EOF without completion or a blank line", () => {
  expect(() => parse(delta("draft"))).toThrow("complete text response");
  const broken = frame(delta("draft")) + frame(complete("draft")).slice(0, -2);
  expect(() => readCompletedChatGptPlanText(encoder.encode(broken))).toThrow("complete text response");
});
test("rejects mismatched final text or item", () => {
  expect(() => parse(delta("draft"), complete("different"))).toThrow("complete text response");
  expect(() => parse(delta("draft"), complete("draft", 2, "other"))).toThrow("complete text response");
});
test("rejects incomplete or failed generation and reversed order", () => {
  for (const type of ["response.incomplete", "response.failed", "error", "response.refusal.done"]) {
    expect(() => parse(delta("draft"), { type }, complete("draft"))).toThrow("complete text response");
  }
  expect(() => parse(delta("draft", 2), complete("draft", 1))).toThrow("complete text response");
});
test("counts UTF-8 bytes and rejects malformed wire text", () => {
  const within = "🌿".repeat(4096);
  expect(parse(delta(within), complete(within))).toBe(within);
  expect(() => parse(delta(within + "а"), complete(within + "а"))).toThrow("complete text response");
  expect(() => readCompletedChatGptPlanText(new Uint8Array([0xc3, 0x28]))).toThrow("complete text response");
});
test("rejects a mismatched SSE event name", () => {
  const wrong = frame(delta("draft")).replace("event: response.output_text.delta", "event: response.completed");
  expect(() => readCompletedChatGptPlanText(encoder.encode(wrong + frame(complete("draft"))))).toThrow("complete text response");
});
