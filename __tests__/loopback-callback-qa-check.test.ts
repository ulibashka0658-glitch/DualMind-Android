import { runLoopbackCallbackQaCheck } from "../context/language-model/loopback-callback-qa-check";

test("does not load the native module outside QA or when the screen is inactive", async () => {
  let loads = 0;
  const get = () => { loads++; return null; };
  expect(await runLoopbackCallbackQaCheck(false, () => true, get)).toBe(null);
  expect(await runLoopbackCallbackQaCheck(true, () => false, get)).toBe(null);
  expect(loads).toBe(0);
});

test("handles a missing module and an older module without the new method", async () => {
  expect(await runLoopbackCallbackQaCheck(true, () => true, () => null)).toBe("unavailable");
  expect(await runLoopbackCallbackQaCheck(true, () => true, () => ({}))).toBe("unavailable");
});

test.each([[true, "passed"], [false, "failed"], ["true", "failed"], [{ ok: true }, "failed"]])(
  "accepts only a literal native success Boolean", async (value, status) => {
    expect(await runLoopbackCallbackQaCheck(true, () => true, () => ({
      async checkCallback() { return value; },
    }))).toBe(status);
  },
);

test("returns only a generic failure on native rejection", async () => {
  expect(await runLoopbackCallbackQaCheck(true, () => true, () => ({
    async checkCallback() { throw new Error("internal native detail"); },
  }))).toBe("failed");
});

test("does not present a late result after the screen or app leaves", async () => {
  let active = true;
  let deliver!: (value: boolean) => void;
  const result = runLoopbackCallbackQaCheck(true, () => active, () => ({
    checkCallback: () => new Promise<boolean>(resolve => { deliver = resolve; }),
  }));
  active = false;
  deliver(true);
  expect(await result).toBe(null);
});
