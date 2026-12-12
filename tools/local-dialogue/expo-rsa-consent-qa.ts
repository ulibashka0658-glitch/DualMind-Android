import { prepareUserInitiatedChatGptConsent } from "../../context/language-model/chatgpt-consent-preparation";

const hostId = "urn:uuid:12345678-1234-4222-8333-123456789abc";
function assertFixture(valid: unknown): asserts valid {
  if (!valid) throw new Error("Offline consent preflight fixture mismatch");
}

/** Memory-only preparation. No native storage, socket, browser, or real account. */
export async function checkLocalConsentPreflight(outer: AbortSignal) {
  function fixture(port: number) {
    const owner = new AbortController();
    const counts = { close: 0, random: 0, load: 0 };
    return {
      owner, counts,
      request: {
        listener: { address: "127.0.0.1" as const, port, close: () => { counts.close++; } },
        client: { kind: "register" as const },
        signal: owner.signal,
        crypto: {
          random32: () => new Uint8Array(32).fill(++counts.random),
          sha256: async () => new Uint8Array(32).fill(7),
        },
        now: () => 10_000,
      },
      async load() { counts.load++; return hostId; },
    };
  }
  async function mustReject(job: Promise<unknown>) {
    const rejected = await job.then(() => false, error =>
      error instanceof Error && error.message === "ChatGPT consent could not be prepared");
    assertFixture(rejected);
  }

  assertFixture(!outer.aborted);
  const automatic = fixture(43217), stopped = fixture(43218), retry = fixture(43219);
  const abort = () => { stopped.owner.abort(); retry.owner.abort(); };
  outer.addEventListener("abort", abort, { once: true });
  let release!: (value: string) => void;
  const held = new Promise<string>(resolve => { release = resolve; });
  try {
    await mustReject(prepareUserInitiatedChatGptConsent({
      ...automatic.request, userInitiated: false,
    }, automatic.load));
    assertFixture(automatic.counts.close === 1 && automatic.counts.load === 0 && automatic.counts.random === 0);

    const waiting = mustReject(prepareUserInitiatedChatGptConsent({
      ...stopped.request, userInitiated: true,
    }, () => { stopped.counts.load++; stopped.owner.abort(); return held; }));
    await waiting;
    assertFixture(stopped.counts.close === 1 && stopped.counts.load === 1 && stopped.counts.random === 0);

    const pending = await prepareUserInitiatedChatGptConsent({
      ...retry.request, userInitiated: true,
    }, retry.load);
    const query = new URL(pending.authorizationUrl).searchParams;
    assertFixture(query.get("ext_agent_host_id") === hostId &&
      query.get("redirect_uri") === "http://127.0.0.1:43219/auth/callback" &&
      query.get("code_challenge_method") === "S256" && retry.counts.load === 1 &&
      Number(retry.counts.close) === 0);
    release(hostId);
    await held;
    assertFixture(stopped.counts.close === 1 && stopped.counts.random === 0);
    retry.owner.abort();
    pending.cancel();
    assertFixture(Number(retry.counts.close) === 1 && !outer.aborted);
  } finally {
    outer.removeEventListener("abort", abort);
    abort();
    release(hostId);
  }
}
