import { createControlDispatcher, type ControlHandlers } from "./dualmind-control-dispatcher";
import { parseControlCommand, type ControlResult } from "./dualmind-control-protocol";

const MAX_COMMAND_BYTES = 8_192;
const MAX_RESULT_BYTES = 32_768;
const allowedReadActions = new Set(["status.read", "diagnostics.read", "models.list", "tasks.list"]);
type ReadHandlers = Pick<ControlHandlers, "status" | "diagnostics" | "models" | "tasks">;

// In-process adapter only. Do not mount on a network listener without an authenticated,
// user-approved session. No mutation handlers or transport credentials are accepted.
export function createReadOnlyControlSession(handlers: ReadHandlers) {
  const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;
  const dispatch = createControlDispatcher({
    status: handlers.status,
    diagnostics: handlers.diagnostics,
    models: handlers.models,
    tasks: handlers.tasks,
    selectModel: () => { throw new Error("read_only"); },
    cancelTask: () => { throw new Error("read_only"); },
    confirm: async () => false,
  });
  const reply = (id: string, error: string): string => {
    const result: ControlResult = { version: 1, id, ok: false, timestamp: new Date().toISOString(), error };
    return JSON.stringify(result);
  };

  return async (frame: unknown): Promise<string> => {
    if (typeof frame !== "string") return reply("invalid", "invalid_frame");
    if (frame.length > MAX_COMMAND_BYTES || byteLength(frame) > MAX_COMMAND_BYTES) {
      return reply("invalid", "frame_too_large");
    }
    let id = "invalid";
    try {
      const command = parseControlCommand(JSON.parse(frame));
      id = command.id;
      if (!allowedReadActions.has(command.action)) return reply(id, "read_only");
      const encoded = JSON.stringify(await dispatch(command));
      return byteLength(encoded) <= MAX_RESULT_BYTES ? encoded : reply(id, "result_too_large");
    } catch {
      return reply(id, "invalid_frame");
    }
  };
}
