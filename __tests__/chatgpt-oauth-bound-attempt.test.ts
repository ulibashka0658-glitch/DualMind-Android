import { prepareBoundChatGptPlanAttempt } from "../context/language-model/chatgpt-oauth-bound-attempt";

function fixture() {
  let time = 0;
  let calls = 0;
  const close = jest.fn();
  const controller = new AbortController();
  const args = {
    listener: { address: "127.0.0.1" as const, port: 43210, close },
    client: { kind: "register" as const },
    hostId: "urn:uuid:12345678-1234-4222-8333-123456789abc",
    signal: controller.signal,
    crypto: { random32: () => new Uint8Array(32).fill(++calls), sha256: async () => new Uint8Array(32) },
    now: () => time,
  };
  return { args, close, controller, elapse: () => { time = 180_000; } };
}

function callback(attempt: Awaited<ReturnType<typeof prepareBoundChatGptPlanAttempt>>, code?: string) {
  const params = new URL(attempt.authorizationUrl).searchParams;
  const url = new URL(params.get("redirect_uri")!);
  url.searchParams.set("state", params.get("state")!);
  if (code) {
    url.searchParams.set("code", code);
    url.searchParams.set("client_id", "oaiapp_fixture_1");
  } else url.searchParams.set("error", "access_denied");
  return url;
}

test("binds the URL to the listener port and closes only after a valid callback", async () => {
  const f = fixture();
  const attempt = await prepareBoundChatGptPlanAttempt(f.args);
  const target = callback(attempt, "synthetic");
  expect(target.port).toBe("43210");
  const wrong = new URL(target);
  wrong.searchParams.set("state", "wrong");
  expect(() => attempt.completeForExchange(wrong.href)).toThrow("state");
  expect(f.close).not.toHaveBeenCalled();
  const completed = attempt.completeForExchange(target.href);
  expect(completed.callback.kind).toBe("registration-candidate");
  expect(completed.isCurrent()).toBe(true);
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(() => attempt.completeForExchange(target.href)).toThrow("no longer active");
  expect(completed.isCurrent()).toBe(true);
  f.controller.abort();
  expect(completed.isCurrent()).toBe(false);
  expect(f.close).toHaveBeenCalledTimes(1);
});

test("closes a denied attempt and returns no exchange code", async () => {
  const f = fixture();
  const attempt = await prepareBoundChatGptPlanAttempt(f.args);
  expect(attempt.completeForExchange(callback(attempt).href).callback).toEqual({ kind: "denied" });
  expect(f.close).toHaveBeenCalledTimes(1);
});

test("expires before accepting a callback and closes once", async () => {
  const f = fixture();
  const attempt = await prepareBoundChatGptPlanAttempt(f.args);
  f.elapse();
  expect(() => attempt.completeForExchange(callback(attempt, "synthetic").href)).toThrow("no longer active");
  attempt.cancel();
  expect(f.close).toHaveBeenCalledTimes(1);
});

test("closes a prepared attempt on abort without waiting for a callback", async () => {
  const f = fixture();
  const attempt = await prepareBoundChatGptPlanAttempt(f.args);
  f.controller.abort();
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(() => attempt.completeForExchange(callback(attempt).href)).toThrow("no longer active");
});

test("closes the listener on invalid consent config and on an already aborted attempt", async () => {
  const f = fixture();
  await expect(prepareBoundChatGptPlanAttempt({ ...f.args, hostId: "bad" })).rejects.toThrow("could not be prepared");
  expect(f.close).toHaveBeenCalledTimes(1);
  const g = fixture();
  g.controller.abort();
  await expect(prepareBoundChatGptPlanAttempt(g.args)).rejects.toThrow("could not be prepared");
  expect(g.close).toHaveBeenCalledTimes(1);
});

test("aborts during crypto preparation without publishing a URL", async () => {
  const f = fixture();
  let resolve!: (value: Uint8Array) => void;
  f.args.crypto.sha256 = () => new Promise<Uint8Array>(done => { resolve = done; });
  const result = prepareBoundChatGptPlanAttempt(f.args);
  f.controller.abort();
  expect(f.close).toHaveBeenCalledTimes(1);
  await expect(result).rejects.toThrow("could not be prepared");
  resolve(new Uint8Array(32));
});
