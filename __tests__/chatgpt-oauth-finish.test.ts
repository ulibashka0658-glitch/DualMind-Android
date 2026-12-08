import { createChatGptOAuthAttempt } from "../context/language-model/chatgpt-oauth-attempt";
import { finishChatGptPlanIdentity } from "../context/language-model/chatgpt-oauth-finish";

async function setup() {
  let seq = 0;
  const attempt = createChatGptOAuthAttempt({
    random32: () => new Uint8Array(32).fill(++seq),
    sha256: async () => new Uint8Array(32).fill(5),
  }, () => 0);
  const started = await attempt.begin(1455, { kind: "register" });
  const makeUrl = (fields: Record<string, string>) => started.redirectUri + "?" +
    new URLSearchParams({ state: started.state, ...fields }).toString();
  const valid = makeUrl({ code: "synthetic", client_id: "oaiapp_fixture" });
  const controller = new AbortController();
  const scope = "openid chatgpt.tokens.use.direct resource.invoke";
  const request = jest.fn(async (_url: string, _init: RequestInit) =>
    new Response(JSON.stringify({ scope, id_token: "fixture-not-a-token" }),
      { headers: { "content-type": "application/json" } }));
  const verifySignature = jest.fn(async () => ({
    iss: "https://auth.openai.com", aud: "oaiapp_fixture", nonce: started.nonce,
    exp: 121, sub: "test-subject",
  }));
  const commitIdentity = jest.fn((): undefined => undefined);
  const finish = (url = valid) => finishChatGptPlanIdentity(attempt, url, controller.signal,
    { request, verifySignature, commitIdentity, nowSeconds: () => 100 });
  return { request, verifySignature, commitIdentity, finish, makeUrl, controller };
}

test("a valid callback exchanges once and commits only the verified identity", async () => {
  const t = await setup();
  await expect(t.finish()).resolves.toBe("verified");
  await expect(t.finish()).rejects.toThrow("No active OAuth attempt");
  expect(t.request).toHaveBeenCalledTimes(1);
  expect(t.request.mock.calls[0][0]).toBe("https://auth.openai.com/api/accounts/oauth/token");
  expect(t.commitIdentity).toHaveBeenCalledWith({
    issuer: "https://auth.openai.com", clientId: "oaiapp_fixture", subject: "test-subject",
  });
});

test("canceling consent never exchanges or persists", async () => {
  const t = await setup();
  await expect(t.finish(t.makeUrl({ error: "access_denied" }))).resolves.toBe("denied");
  expect(t.request).not.toHaveBeenCalled();
  expect(t.commitIdentity).not.toHaveBeenCalled();
});

test.each([
  JSON.stringify({ scope: "openid", id_token: "fixture" }),
  "x".repeat(65537),
])("unusable token response cannot reach verification or persistence", async body => {
  const t = await setup();
  t.request.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "application/json" } }));
  await expect(t.finish()).rejects.toThrow("could not be verified");
  expect(t.verifySignature).not.toHaveBeenCalled();
  expect(t.commitIdentity).not.toHaveBeenCalled();
});

test("late signature verification after abort cannot commit identity", async () => {
  const t = await setup();
  const verify = t.verifySignature.getMockImplementation()!;
  t.verifySignature.mockImplementationOnce(async () => {
    t.controller.abort();
    return verify();
  });
  await expect(t.finish()).rejects.toThrow("ChatGPT sign-in canceled");
  expect(t.commitIdentity).not.toHaveBeenCalled();
});

test("deadline releases a hung request and cancels a late response body", async () => {
  jest.useFakeTimers();
  try {
    const t = await setup();
    let deliver!: (response: Response) => void;
    t.request.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    const done = expect(t.finish()).rejects.toThrow("ChatGPT sign-in canceled");
    await jest.advanceTimersByTimeAsync(30_000);
    await done;
    const cancel = jest.fn();
    const response = new Response(new ReadableStream({ cancel }), {
      headers: { "content-type": "application/json" },
    });
    deliver(response);
    await jest.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(t.request.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(t.verifySignature).not.toHaveBeenCalled();
    expect(t.commitIdentity).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test("canceling while verification is hung releases the caller before it can commit", async () => {
  const t = await setup();
  let entered!: () => void;
  const verifying = new Promise<void>(resolve => { entered = resolve; });
  t.verifySignature.mockImplementationOnce(() => {
    entered();
    return new Promise(() => {});
  });
  const done = expect(t.finish()).rejects.toThrow("ChatGPT sign-in canceled");
  await verifying;
  t.controller.abort();
  await done;
  expect(t.commitIdentity).not.toHaveBeenCalled();
});

test("abort closes a stalled JSON body without committing", async () => {
  const t = await setup();
  let entered!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const cancel = jest.fn();
  const body = new ReadableStream({
    pull() { entered(); },
    cancel,
  }, { highWaterMark: 0 });
  const response = new Response(null, { headers: { "content-type": "application/json" } });
  // Expose the exact stream under test; the Jest Response shim may wrap or read a constructor body.
  Object.defineProperty(response, "body", { value: body });
  t.request.mockResolvedValueOnce(response);
  const done = expect(t.finish()).rejects.toThrow("ChatGPT code exchange could not be verified");
  try {
    await mustEnter(reading, "reading the token response");
  } finally {
    t.controller.abort();
    await done;
  }
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(t.commitIdentity).not.toHaveBeenCalled();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function mustEnter(ready: Promise<void>, step: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([ready, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Fixture did not reach " + step)), 2000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

test.each(["replace", "cancel"])("a late verified identity cannot commit after %s", async mode => {
  let seq = 0;
  const attempt = createChatGptOAuthAttempt({
    random32: () => new Uint8Array(32).fill(++seq),
    sha256: async () => new Uint8Array(32).fill(5),
  }, () => 0);
  const started = deferred<void>();
  const late = deferred<void>();
  const controller = new AbortController();
  const commitIdentity = jest.fn((): undefined => undefined);
  const request = async () => new Response(JSON.stringify({
    scope: "openid chatgpt.tokens.use.direct resource.invoke", id_token: "fixture",
  }), { headers: { "content-type": "application/json" } });
  async function begin(subject: string, wait: () => Promise<void>) {
    const entry = await attempt.begin(1455, { kind: "register" });
    const callback = entry.redirectUri + "?" + new URLSearchParams({
      state: entry.state, code: "synthetic", client_id: "oaiapp_fixture",
    }).toString();
    return () => finishChatGptPlanIdentity(attempt, callback, controller.signal, {
      nowSeconds: () => 100,
      request,
      commitIdentity,
      async verifySignature() {
        await wait();
        return {
          iss: "https://auth.openai.com", aud: "oaiapp_fixture", nonce: entry.nonce,
          exp: 121, sub: subject,
        };
      },
    });
  }
  const finishA = await begin("account-a", () => { started.resolve(); return late.promise; });
  const resultA = expect(finishA()).rejects.toThrow("ChatGPT sign-in canceled");
  try {
    await mustEnter(started.promise, "signature verification for A");
    if (mode === "replace") {
      const finishB = await begin("account-b", async () => {});
      await expect(finishB()).resolves.toBe("verified");
    } else {
      attempt.cancel();
    }
  } finally {
    late.resolve();
    await resultA;
  }
  if (mode === "replace") {
    expect(commitIdentity).toHaveBeenCalledTimes(1);
    expect(commitIdentity).toHaveBeenCalledWith({
      issuer: "https://auth.openai.com", clientId: "oaiapp_fixture", subject: "account-b",
    });
  } else {
    expect(commitIdentity).not.toHaveBeenCalled();
  }
});
