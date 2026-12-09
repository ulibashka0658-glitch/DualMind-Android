import { buildChatGptPlanRequestBody } from "../context/language-model/chatgpt-plan-request-body";

const base = {
  model: "test-model",
  messages: [{ role: "user", content: "Привет" }] as const,
  grantedScopes: ["chatgpt.tokens.use.direct"],
  requireServerOutputCap: false,
};

test("serializes only the documented text-only HTTP fields", () => {
  const payload = {
    ...base,
    messages: [{ role: "assistant", content: "Контекст", secret: "not sent" }, ...base.messages] as const,
    previous_response_id: "not sent",
    temperature: 0.4,
    max_output_tokens: 96,
  };
  expect(JSON.parse(buildChatGptPlanRequestBody(payload))).toEqual({
    model: "test-model", store: false, stream: true,
    input: [{ role: "assistant", content: "Контекст" }, { role: "user", content: "Привет" }],
  });
});
test("rejects a missing exact scope and requires acknowledging the lack of a server output cap", () => {
  expect(() => buildChatGptPlanRequestBody({ ...base, grantedScopes: ["chatgpt.tokens.use.direct.extra"] })).toThrow("scope unavailable");
  expect(() => buildChatGptPlanRequestBody({ ...base, requireServerOutputCap: undefined })).toThrow("server output cap");
  expect(() => buildChatGptPlanRequestBody({ ...base, requireServerOutputCap: true })).toThrow("server output cap");
});
test("rejects an empty context, too many turns and assistant-only continuation", () => {
  expect(() => buildChatGptPlanRequestBody({ ...base, messages: [] })).toThrow("text context");
  expect(() => buildChatGptPlanRequestBody({ ...base, messages: Array(9).fill(base.messages[0]) })).toThrow("text context");
  expect(() => buildChatGptPlanRequestBody({ ...base, messages: [{ role: "assistant", content: "Stop" }] })).toThrow("end with user text");
});
test("enforces the total text limit in UTF-8 bytes", () => {
  const content = "🌿".repeat(4096);
  expect(JSON.parse(buildChatGptPlanRequestBody({ ...base, messages: [{ role: "user", content }] })).input[0].content).toBe(content);
  expect(() => buildChatGptPlanRequestBody({
    ...base, messages: [{ role: "assistant", content }, { role: "user", content: "a" }],
  })).toThrow("byte limit");
});
test("rejects invalid model selectors", () => {
  for (const model of ["", " test-model", "test\n", "https://example.com", "x".repeat(129)]) {
    expect(() => buildChatGptPlanRequestBody({ ...base, model })).toThrow("Invalid ChatGPT plan model");
  }
});
