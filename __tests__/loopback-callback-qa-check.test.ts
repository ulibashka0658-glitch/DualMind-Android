import { runLoopbackCallbackQaCheck, type LoopbackCallbackQaBridge } from "../context/language-model/loopback-callback-qa-check";

const a = "12345678-1234-4222-8333-123456789abc";
const b = "12345678-1234-4222-8333-123456789def";
const bridge = (overrides: LoopbackCallbackQaBridge = {}): LoopbackCallbackQaBridge => ({
  reserveCallbackCheck: async () => a,
  runCallbackCheck: async () => true,
  cancelCallbackCheck: async () => undefined,
  ...overrides,
});

test("does not load a bridge unless QA is active", async () => {
  let loads = 0;
  const get = () => { loads++; return null; };
  const signal = new AbortController().signal;
  expect(await runLoopbackCallbackQaCheck(false, () => true, get, signal)).toBe(null);
  expect(await runLoopbackCallbackQaCheck(true, () => false, get, signal)).toBe(null);
  expect(loads).toBe(0);
});

test("fails closed with an older native bridge or a malformed reservation", async () => {
  const signal = new AbortController().signal;
  expect(await runLoopbackCallbackQaCheck(true, () => true, () => ({}), signal)).toBe("unavailable");
  expect(await runLoopbackCallbackQaCheck(true, () => true, () => bridge({ reserveCallbackCheck: async () => "bad" }), signal)).toBe("failed");
});

test("accepts only literal success and returns generic active failures", async () => {
  for (const [result, status] of [[true, "passed"], [false, "failed"], ["true", "failed"]] as const) {
    expect(await runLoopbackCallbackQaCheck(true, () => true, () => bridge({ runCallbackCheck: async () => result }), new AbortController().signal)).toBe(status);
  }
  expect(await runLoopbackCallbackQaCheck(true, () => true, () => bridge({
    runCallbackCheck: async () => { throw new Error("native details"); },
  }), new AbortController().signal)).toBe("failed");
});

test("leaving before reservation returns cancels the exact ID without dispatching it", async () => {
  const abort = new AbortController();
  const stopped: string[] = [];
  let runs = 0;
  let reserve!: (value: string) => void;
  const outcome = runLoopbackCallbackQaCheck(true, () => true, () => bridge({
    reserveCallbackCheck: () => new Promise(resolve => { reserve = resolve; }),
    runCallbackCheck: async () => { runs++; return true; },
    cancelCallbackCheck: async id => { stopped.push(id); },
  }), abort.signal);
  abort.abort();
  abort.abort();
  reserve(a);
  expect(await outcome).toBe(null);
  expect(stopped).toEqual([a]);
  expect(runs).toBe(0);
});

test("leaving during a request suppresses its late error without canceling a new attempt", async () => {
  const abort = new AbortController();
  const stopped: string[] = [];
  const stop = async (id: string) => { stopped.push(id); };
  let fail!: (reason: Error) => void;
  const outcome = runLoopbackCallbackQaCheck(true, () => true, () => bridge({
    runCallbackCheck: () => new Promise((_, reject) => { fail = reject; }),
    cancelCallbackCheck: stop,
  }), abort.signal);
  await Promise.resolve();
  abort.abort();
  const newer = runLoopbackCallbackQaCheck(true, () => true, () => bridge({
    reserveCallbackCheck: async () => b,
    cancelCallbackCheck: stop,
  }), new AbortController().signal);
  fail(new Error("old transport error"));
  expect(await outcome).toBe(null);
  expect(await newer).toBe("passed");
  expect(stopped).toEqual([a]);
});
