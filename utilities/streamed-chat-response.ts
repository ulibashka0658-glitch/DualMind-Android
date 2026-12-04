import { updateContent } from "message-nodes";
import type { MessageNode } from "message-nodes";

type Target = Pick<MessageNode<string>, "id" | "root" | "parent">;

export function applyStreamedChatResponse(
  current: Record<string, MessageNode<string>>,
  expected: Target | undefined,
  content: string,
  updateTime: string,
): Record<string, MessageNode<string>> {
  if (!expected) return current;
  const target = current[expected.id];
  if (!target || target.role !== "assistant" ||
      target.root !== expected.root || target.parent !== expected.parent) return current;

  return updateContent(current, expected.id, content, metadata => ({ ...metadata, updateTime }));
}
