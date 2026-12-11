import { createChatGptOAuthAttempt } from "../../context/language-model/chatgpt-oauth-attempt";
import { createChatGptPlanCatalogSession } from "../../context/language-model/chatgpt-plan-catalog-session";
import { catalogRsaFixture } from "./expo-rsa-catalog-public-fixture";

type CatalogSession = ReturnType<typeof createChatGptPlanCatalogSession>;
type SignInAdapters = Parameters<CatalogSession["finishSignIn"]>[3];
type SignatureAdapters = NonNullable<SignInAdapters["signatureVerification"]>;
export type FixtureVerifyRs256 = NonNullable<SignatureAdapters["verifyRs256"]>;

const tokenUrl = "https://auth.openai.com/api/accounts/oauth/token";
const keysUrl = "https://auth.openai.com/.well-known/jwks.json";
const modelsUrl = "https://api.openai.com/v1/models";
const textUrl = "https://api.openai.com/v1/responses";
const client = "dualmind-fixture-client";
const code = "dualmind-local-fixture-code";
const grant = "dualmind.synthetic.grant";
const model = { slug: "fixture:android-rsa", display_name: "Локальный каталог 🌿", visibility: "list" };
const textInput = {
  model: model.slug,
  messages: [{ role: "user", content: "Локальная проверка обмена" }],
  requireServerOutputCap: false,
} as const;
const followup = { role: "user", content: "Повтори маркер первой реплики" } as const;
function frame(value: unknown) {
  return "data: " + JSON.stringify(value) + "\n\n";
}

function requireFixture(test: unknown): asserts test {
  if (!test) throw new Error("Offline RSA catalog fixture mismatch");
}

function syntheticBody(url: string, type: string, value: string): Response {
  // EOF/cancellation are exercised by the real bounded readers. This is purely
  // a local reader for fixture bytes, not a platform Response or HTTP transport.
  const bytes = new TextEncoder().encode(value);
  let offset = 0;
  let closed = false;
  const cancel = async () => { closed = true; };
  const reader = {
    async read() {
      if (closed || offset === bytes.length) return { done: true };
      const part = bytes.subarray(offset, offset + 17);
      offset += part.length;
      return { value: part, done: false };
    },
    cancel,
    releaseLock() { closed = true; },
  };
  return {
    url, ok: true, status: 200, redirected: false,
    headers: { get: (name: string) => name.toLowerCase() === "content-type" ? type : null },
    body: { getReader: () => reader, cancel },
  } as unknown as Response;
}

function syntheticJson(url: string, value: unknown): Response {
  return syntheticBody(url, "application/json", JSON.stringify(value));
}

async function mustReject(operation: Promise<unknown>) {
  try {
    await operation;
  } catch {
    return;
  }
  throw new Error("Offline RSA catalog unexpectedly authorized");
}

/** Runs sign-in, catalog and two text turns using only fixture bytes and injected RSA. */
export async function checkLocalRsaCatalogFlow(verifyRs256: FixtureVerifyRs256, outer: AbortSignal, marker: string) {
  requireFixture(!outer.aborted && /^[a-f0-9]{32}$/.test(marker));
  const firstFixtureReply = "Локальная первая реплика 🌿 " + marker;
  const secondFixtureReply = "Маркер из контекста: " + marker;
  for (const [token, expectedRsa, expectedCatalog] of [
    [catalogRsaFixture.token, true, true],
    [catalogRsaFixture.tamperedToken, false, false],
    [catalogRsaFixture.wrongNonceToken, true, false],
  ] as const) {
    requireFixture(!outer.aborted);
    const consent = new AbortController();
    const abort = () => consent.abort();
    outer.addEventListener("abort", abort, { once: true });
    const session = createChatGptPlanCatalogSession();
    const ledger: string[] = [];
    let randomCall = 0;
    let textRequests = 0;
    let rsa: boolean | undefined;
    try {
      const attempt = createChatGptOAuthAttempt({
        random32: () => new Uint8Array(32).fill(++randomCall),
        sha256: async () => Uint8Array.from(catalogRsaFixture.challengeBytes),
      }, () => 10_000);
      const start = await attempt.begin(1455, { kind: "register" });
      const reply = start.redirectUri + "?" + new URLSearchParams({ state: start.state, code, client_id: client });
      const signIn = session.finishSignIn(attempt, reply, { approved: true, signal: consent.signal }, {
        nowSeconds: () => 100,
        async request(url, init) {
          requireFixture(url === tokenUrl && init.method === "POST" && init.credentials === "omit" &&
            init.redirect === "error" && !init.signal?.aborted && typeof init.body === "string");
          const body = new URLSearchParams(init.body);
          requireFixture(body.get("client_id") === client && body.get("code") === code &&
            body.get("redirect_uri") === start.redirectUri && body.get("resource") === "https://api.openai.com/v1");
          ledger.push("token");
          return syntheticJson(url, {
            token_type: "Bearer", access_token: grant, expires_in: 20,
            scope: "chatgpt.tokens.use.direct resource.invoke", id_token: token,
          });
        },
        signatureVerification: {
          async request(url, init) {
            requireFixture(url === keysUrl && init.method === "GET" && init.credentials === "omit" &&
              init.redirect === "error" && !init.signal?.aborted &&
              (init.headers as Record<string, string>)?.Authorization === undefined);
            ledger.push("keys");
            return syntheticJson(url, { keys: [catalogRsaFixture.jwk] });
          },
          async verifyRs256(bytes, signal) {
            ledger.push("rsa");
            rsa = await verifyRs256(bytes, signal);
            return rsa;
          },
        },
      }, undefined, { capturePlanAccess: true });
      const requestCatalog = async (url: string, init: RequestInit) => {
        ledger.push("catalog");
        requireFixture(url === modelsUrl && init.method === "GET" && init.credentials === "omit" &&
          init.redirect === "error" && !init.signal?.aborted &&
          (init.headers as Record<string, string>)?.Authorization === "Bearer " + grant);
        return syntheticJson(url, { models: [model] });
      };
      const requestText = async (url: string, init: RequestInit) => {
        const counter = ++textRequests;
        ledger.push("text-" + counter);
        requireFixture(url === textUrl && init.method === "POST" && init.credentials === "omit" &&
          init.redirect === "error" && init.cache === "no-store" && !init.signal?.aborted && typeof init.body === "string" &&
          (init.headers as Record<string, string>)?.Authorization === "Bearer " + grant);
        const body = JSON.parse(init.body);
        const requiredHistory = counter === 1 ? textInput.messages : [
          ...textInput.messages, { role: "assistant", content: firstFixtureReply }, followup,
        ];
        requireFixture((counter === 1 || counter === 2) && body.model === model.slug &&
          body.store === false && body.stream === true && !Object.hasOwn(body, "previous_response_id") &&
          JSON.stringify(body.input) === JSON.stringify(requiredHistory));
        const id = "qa_local_msg_" + counter;
        const replyText = counter === 1 ? firstFixtureReply : secondFixtureReply;
        return syntheticBody(url, "text/event-stream",
          frame({ type: "response.output_text.delta", sequence_number: 1, item_id: id,
            output_index: 0, content_index: 0, delta: replyText }) +
          frame({ type: "response.completed", sequence_number: 2, response: {
            status: "completed", output: [{ type: "message", status: "completed", role: "assistant", id,
              content: [{ type: "output_text", text: replyText }] }],
          } }));
      };
      if (expectedCatalog) {
        requireFixture(await signIn === "verified");
        await mustReject(session.exchangeAuthorizedText(textInput, requestText, outer));
        const catalog = await session.loadAuthorizedCatalog(requestCatalog);
        requireFixture(catalog.length === 1 && catalog[0].slug === model.slug &&
          catalog[0].displayName === model.display_name);
        const firstReply = await session.exchangeAuthorizedText(textInput, requestText, outer);
        requireFixture(firstReply === firstFixtureReply);
        const secondInput = { ...textInput, messages: [
          ...textInput.messages, { role: "assistant", content: firstReply }, followup,
        ] } as const;
        const secondReply = await session.exchangeAuthorizedText(secondInput, requestText, outer);
        requireFixture(secondReply === secondFixtureReply);
        consent.abort();
        await mustReject(session.exchangeAuthorizedText(secondInput, requestText, outer));
        await mustReject(session.loadAuthorizedCatalog(requestCatalog));
        await mustReject(session.exchangeAuthorizedText(textInput, requestText, outer));
      } else {
        await mustReject(signIn);
        await mustReject(session.loadAuthorizedCatalog(requestCatalog));
        await mustReject(session.exchangeAuthorizedText(textInput, requestText, outer));
      }
      requireFixture(!outer.aborted && rsa === expectedRsa &&
        ledger.join(",") === (expectedCatalog ? "token,keys,rsa,catalog,text-1,text-2" : "token,keys,rsa"));
    } finally {
      outer.removeEventListener("abort", abort);
      session.revoke();
      consent.abort();
    }
  }
}
