import { applyStreamedChatResponse } from "@/utilities/streamed-chat-response";
import type { MessageNode } from "message-nodes";

const response: MessageNode<string> = { id: "response", role: "assistant", content: "", root: "chat", parent: "question" };
const archived: MessageNode<string> = { id: "archive", role: "user", content: "other chat", root: "archive", metadata: { archived: true } };
const time = "2026-12-04T15:00:00.000Z";

test("a deferred chunk changes only its existing response, retaining intervening archive edits", async () => {
  let current = { response, archive: { ...archived, metadata: { archived: false } } };
  const write = Promise.resolve().then(() => applyStreamedChatResponse(current, response, "late text", time));
  current = { response, archive: { ...archived, metadata: { archived: true } } };
  const result = await write;
  expect(result.archive).toEqual(archived);
  expect(result.response.content).toBe("late text");
  expect(result.response.metadata?.updateTime).toBe(time);
});

test("an absent or mismatched response does not recreate a removed conversation", () => {
  const onlyArchive = { archive: archived };
  expect(applyStreamedChatResponse(onlyArchive, undefined, "late", time)).toBe(onlyArchive);
  expect(applyStreamedChatResponse(onlyArchive, response, "late", time)).toBe(onlyArchive);

  for (const other of [
    { ...response, root: "other-chat" },
    { ...response, parent: "other-question" },
    { ...response, role: "user" },
  ]) {
    const current = { response: other, archive: archived };
    expect(applyStreamedChatResponse(current, response, "late", time)).toBe(current);
  }
});
