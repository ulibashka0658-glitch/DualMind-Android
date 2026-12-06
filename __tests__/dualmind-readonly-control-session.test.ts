import { createReadOnlyControlSession } from "@/utils/dualmind-readonly-control-session";

const command = (id: string, action: string, params?: object) =>
  JSON.stringify({ version: 1, id, action, ...(params ? { params } : {}) });

function makeSession() {
  const status = jest.fn(() => ({ ready: true, password: "fixture-only" }));
  const diagnostics = jest.fn(() => ({ lines: Array.from({ length: 10 }, () => "ф".repeat(2200)) }));
  const receive = createReadOnlyControlSession({ status, diagnostics, models: () => [], tasks: () => [] });
  return { receive, status, diagnostics };
}

test("redacts read-only data and refuses a replay in the same session", async () => {
  const { receive, status } = makeSession();
  const request = command("test_read", "status.read");
  expect(JSON.parse(await receive(request))).toMatchObject({
    ok: true, data: { ready: true, password: "[REDACTED]" },
  });
  expect(JSON.parse(await receive(request))).toMatchObject({ ok: false, error: "duplicate_command" });
  expect(status).toHaveBeenCalledTimes(1);
});

test("rejects state changes and malformed or oversized input without calling a handler", async () => {
  const { receive, status, diagnostics } = makeSession();
  expect(JSON.parse(await receive(command("test_mutate", "models.stop")))).toMatchObject({ error: "read_only" });
  expect(JSON.parse(await receive("{"))).toMatchObject({ error: "invalid_frame" });
  expect(JSON.parse(await receive(command("test_bytes", "status.read", { label: "ф".repeat(4200) })))).toMatchObject({ error: "frame_too_large" });
  expect(status).not.toHaveBeenCalled();
  expect(diagnostics).not.toHaveBeenCalled();
});

test("does not return a result that exceeds the UTF-8 output limit", async () => {
  const { receive, diagnostics } = makeSession();
  const result = JSON.parse(await receive(command("test_overflow", "diagnostics.read")));
  expect(result).toMatchObject({ ok: false, error: "result_too_large" });
  expect(result).not.toHaveProperty("data");
  expect(diagnostics).toHaveBeenCalledTimes(1);
});
