import { prepareUserInitiatedChatGptConsent, type ChatGptConsentPreparation } from "../context/language-model/chatgpt-consent-preparation";

const id = "urn:uuid:12345678-1234-4222-8333-123456789abc";
function fixture() {
  const abort = new AbortController();
  const calls = { close: 0, random: 0, load: 0, ms: 0 };
  const request: ChatGptConsentPreparation = {
    userInitiated: true, signal: abort.signal, client: { kind: "register" },
    listener: { address: "127.0.0.1", port: 43219, close: () => { calls.close++; } },
    crypto: {
      random32: () => { calls.random++; return new Uint8Array(32).fill(calls.random); },
      sha256: async () => new Uint8Array(32).fill(4),
    },
    now: () => calls.ms,
  };
  return { request, abort, calls, load: async () => { calls.load++; return id; } };
}

test("no explicit activation or a prior abort closes the listener without reading storage", async () => {
  for (const priorAbort of [false, true]) {
    const { request, abort, calls, load } = fixture();
    if (priorAbort) abort.abort();
    await expect(prepareUserInitiatedChatGptConsent({ ...request, userInitiated: priorAbort }, load)).rejects.toThrow("could not be prepared");
    expect([calls.close, calls.random, calls.load]).toEqual([1, 0, 0]);
  }
});

test("binds the persisted ID to the local attempt and transfers listener ownership", async () => {
  const { request, abort, calls, load } = fixture();
  const pending = await prepareUserInitiatedChatGptConsent(request, load);
  const url = new URL(pending.authorizationUrl);
  expect(url.searchParams.get("ext_agent_host_id")).toBe(id);
  expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:43219/auth/callback");
  expect([calls.close, calls.random, calls.load]).toEqual([0, 3, 1]);
  abort.abort();
  pending.cancel();
  expect(calls.close).toBe(1);
});

test("aborting before storage resolves closes once and never starts the OAuth attempt", async () => {
  const { request, abort, calls } = fixture();
  let resolve!: (value: string) => void;
  const stored = new Promise<string>(done => { resolve = done; });
  const result = prepareUserInitiatedChatGptConsent(request, () => { calls.load++; return stored; });
  await Promise.resolve();
  abort.abort();
  await expect(result).rejects.toThrow("could not be prepared");
  resolve(id);
  await Promise.resolve();
  expect([calls.close, calls.random, calls.load]).toEqual([1, 0, 1]);
});

test("expired or invalid storage results cannot start an attempt", async () => {
  for (const expired of [false, true]) {
    const { request, calls } = fixture();
    await expect(prepareUserInitiatedChatGptConsent(request, async () => {
      calls.ms = expired ? 10_000 : 0;
      return expired ? id : "invalid";
    })).rejects.toThrow("could not be prepared");
    expect([calls.close, calls.random]).toEqual([1, 0]);
  }
});

test("a native storage error stays private and releases the listener", async () => {
  const { request, calls } = fixture();
  await expect(prepareUserInitiatedChatGptConsent(request, async () => {
    throw new Error("native details");
  })).rejects.toThrow(/^ChatGPT consent could not be prepared$/);
  expect([calls.close, calls.random]).toEqual([1, 0]);
});

test("an invalid listener port cannot create a persisted installation ID", async () => {
  for (const port of [0, 1023, 65536, 43219.1, NaN]) {
    const { request, calls, load } = fixture();
    await expect(prepareUserInitiatedChatGptConsent({
      ...request, listener: { ...request.listener, port },
    }, load)).rejects.toThrow("could not be prepared");
    expect([calls.close, calls.random, calls.load]).toEqual([1, 0, 0]);
  }
});

test("rejects a listener rebound while waiting for storage", async () => {
  const { request, calls } = fixture();
  const listener = { ...request.listener };
  await expect(prepareUserInitiatedChatGptConsent({ ...request, listener }, async () => {
    listener.port++;
    return id;
  })).rejects.toThrow("could not be prepared");
  expect([calls.close, calls.random]).toEqual([1, 0]);
});
