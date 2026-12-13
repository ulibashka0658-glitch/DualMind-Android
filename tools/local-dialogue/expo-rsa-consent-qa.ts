import { prepareUserInitiatedChatGptConsent } from "../../context/language-model/chatgpt-consent-preparation";
import { createForegroundChatGptConsent } from "../../context/language-model/chatgpt-foreground-consent";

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
  const late = fixture(43220);
  let bindCount = 0;
  let releaseBind!: () => void;
  const waitingForBind = new Promise<void>(resolve => { releaseBind = resolve; });
  const control = createForegroundChatGptConsent(async () => {
    bindCount++;
    if (bindCount !== 1) return retry.request;
    await waitingForBind;
    return late.request;
  }, retry.load);
  const abort = () => { stopped.owner.abort(); control.setForeground(false); };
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

    // Simulate leaving and returning to the offline QA screen while the
    // first binder is still pending. No new bind may overlap that cleanup.
    assertFixture(await control.beginFromPress() === undefined && bindCount === 0);
    control.setForeground(true);
    assertFixture(bindCount === 0);
    const stale = control.beginFromPress();
    control.setForeground(false);
    control.setForeground(true);
    assertFixture(await control.beginFromPress() === undefined && Number(bindCount) === 1);
    releaseBind();
    assertFixture(await stale === undefined && late.counts.close === 1 && retry.counts.load === 0);
    assertFixture(!outer.aborted);

    const pending = await control.beginFromPress();
    assertFixture(pending && Number(bindCount) === 2);
    const query = new URL(pending.authorizationUrl).searchParams;
    assertFixture(query.get("ext_agent_host_id") === hostId &&
      query.get("redirect_uri") === "http://127.0.0.1:43219/auth/callback" &&
      query.get("code_challenge_method") === "S256" && Number(retry.counts.load) === 1 &&
      Number(retry.counts.close) === 0);
    release(hostId);
    await held;
    assertFixture(stopped.counts.close === 1 && stopped.counts.random === 0);
    control.setForeground(false);
    pending.cancel();
    assertFixture(Number(retry.counts.close) === 1 && !outer.aborted);
  } finally {
    outer.removeEventListener("abort", abort);
    abort();
    releaseBind();
    release(hostId);
  }
}
