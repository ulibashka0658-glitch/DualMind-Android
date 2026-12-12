import { createChatGptIdSignatureVerifier } from "./chatgpt-id-signature";
import { finishChatGptPlanIdentity } from "./chatgpt-oauth-finish";
import { CHATGPT_PLAN_CATALOG_TIMEOUT_MS, createChatGptPlanModelCatalogLoader } from "./chatgpt-plan-model-catalog-loader";
import { exchangeChatGptPlanTextTurn } from "./chatgpt-plan-text-turn";

import { createChatGptPlanModelTransport } from "./chatgpt-plan-model-transport";

type Finish = Parameters<typeof finishChatGptPlanIdentity>;
type Identity = Readonly<Parameters<Finish[3]["commitIdentity"]>[0]>;
type PlanAccess = NonNullable<Parameters<Finish[3]["commitIdentity"]>[1]>;
type LegacyVerifier = NonNullable<Finish[3]["verifySignature"]>;
type VerifierAdapters = Parameters<typeof createChatGptIdSignatureVerifier>[0];
type FinishAdapters = Pick<Finish[3], "request" | "nowSeconds"> & (
  | { verifySignature: LegacyVerifier; signatureVerification?: never }
  | { signatureVerification: VerifierAdapters; verifySignature?: never }
);
type ModelRequest = Parameters<typeof createChatGptPlanModelTransport>[0]["request"];
type Loader = ReturnType<typeof createChatGptPlanModelCatalogLoader>;
type CatalogResponse = ReturnType<Parameters<Loader["load"]>[0]>;
type TextInput = Omit<Parameters<typeof exchangeChatGptPlanTextTurn>[0], "grantedScopes">;
type TextRequest = ModelRequest;
const RESPONSES_URL = "https://api.openai.com/v1/responses";

type Session = {
  identity?: Identity;
  access?: PlanAccess;
  nowSeconds?: () => number;
  consent: AbortSignal;
  onRevoke: () => void;
  signIn: AbortController;
  catalog: Loader;
  catalogVersion: number;
  allowedModels?: Set<string>;
  activeText?: AbortController;
};

/**
 * In-memory gate for one explicitly approved account at a time.
 * The trusted caller owns the consent lifetime and provides I/O and signature
 * verification. An optional credential is held only in this session, never stored.
 */
export function createChatGptPlanCatalogSession() {
  let current: Session | null = null;
  const invalidateText = (session: Session) => {
    const active = session.activeText;
    session.activeText = undefined;
    session.allowedModels = undefined;
    active?.abort();
  };
  const discardAccess = (session: Session, grant: PlanAccess) => {
    if (session.access !== grant) return;
    // Remove the exact grant before abort listeners can reenter. A clock
    // adjustment must never revive credentials observed at their deadline.
    session.access = undefined;
    session.nowSeconds = undefined;
    invalidateText(session);
  };
  const observeExpiry = (session: Session, grant: PlanAccess, now: number) => {
    if (Number.isFinite(now) && now >= grant.expiresAtSeconds) discardAccess(session, grant);
  };
  const close = (session: Session) => {
    if (current === session) current = null;
    session.consent.removeEventListener("abort", session.onRevoke);
    session.identity = undefined;
    session.access = undefined;
    session.nowSeconds = undefined;
    invalidateText(session);
    session.signIn.abort();
    session.catalog.invalidate();
  };
  async function loadCatalog(open: (identity: Identity, signal: AbortSignal) => CatalogResponse, signal?: AbortSignal) {
    const session = current;
    const identity = session?.identity;
    if (!session || !identity || session.consent.aborted) throw new Error("ChatGPT plan session unavailable");
    const stillCurrent = () => current === session && !session.consent.aborted && session.identity === identity;
    const models = await session.catalog.load(innerSignal => {
      if (!stillCurrent()) throw new Error("ChatGPT model catalog cancelled");
      return open(identity, innerSignal);
    }, signal);
    if (!stillCurrent()) throw new Error("ChatGPT model catalog cancelled");
    return models;
  }
  return {
    revoke() {
      if (current) close(current);
    },
    async finishSignIn(
      attempt: Finish[0], callbackUrl: string,
      consent: { approved: boolean; signal: AbortSignal },
      adapters: FinishAdapters, savedSubject?: string,
      options?: { capturePlanAccess: boolean },
    ) {
      if (consent.approved !== true || consent.signal.aborted) {
        throw new Error("ChatGPT plan consent unavailable");
      }
      const previous = current;
      const session: Session = {
        consent: consent.signal, onRevoke: () => close(session),
        signIn: new AbortController(), catalog: createChatGptPlanModelCatalogLoader(), catalogVersion: 0,
      };
      current = session;
      session.consent.addEventListener("abort", session.onRevoke, { once: true });
      try {
        if (previous) close(previous);
        if (session.consent.aborted || current !== session) throw new Error("ChatGPT sign-in canceled");
        const prepared: { identity?: Identity; access?: PlanAccess } = {};
        const verifier = adapters.signatureVerification !== undefined
          ? { verifySignatureForAttempt: createChatGptIdSignatureVerifier(adapters.signatureVerification) }
          : { verifySignature: adapters.verifySignature };
        const result = await finishChatGptPlanIdentity(attempt, callbackUrl, session.signIn.signal, {
          ...verifier,
          request: adapters.request,
          nowSeconds: adapters.nowSeconds,
          capturePlanAccess: options?.capturePlanAccess === true,
          commitIdentity(identity, access) {
            prepared.identity = Object.freeze({ ...identity });
            prepared.access = access;
            return undefined;
          },
        }, savedSubject);
        if (current !== session || session.consent.aborted) throw new Error("ChatGPT sign-in canceled");
        if (result === "denied") {
          close(session);
          return result;
        }
        if (!prepared.identity) throw new Error("ChatGPT plan identity unavailable");
        session.identity = prepared.identity;
        session.access = prepared.access;
        if (prepared.access) session.nowSeconds = adapters.nowSeconds;
        return result;
      } catch (error) {
        close(session);
        throw error;
      }
    },
    loadCatalog,
    async loadAuthorizedCatalog(request: ModelRequest, signal?: AbortSignal) {
      // A caller that is already cancelled must not withdraw the current
      // account's catalog or cancel its in-flight text operation.
      if (signal?.aborted) throw new Error("ChatGPT model catalog cancelled");
      const session = current;
      const grant = session?.access;
      if (!session || !grant || !session.nowSeconds) throw new Error("ChatGPT plan access unavailable");
      const nowSeconds = session.nowSeconds;
      const version = ++session.catalogVersion;
      invalidateText(session);
      if (current !== session || version !== session.catalogVersion) {
        throw new Error("ChatGPT model catalog cancelled");
      }
      const transport = createChatGptPlanModelTransport({
        nowSeconds() {
          const now = nowSeconds();
          observeExpiry(session, grant, now);
          return now;
        },
        request,
        async readVerifiedCredential(identity, operation) {
          if (current !== session || session.consent.aborted || operation.aborted ||
              session.identity !== identity || session.access !== grant) return null;
          return { identity, ...grant };
        },
      });
      const checkCurrent = () => {
        const now = nowSeconds();
        observeExpiry(session, grant, now);
        if (current !== session || session.consent.aborted || signal?.aborted || version !== session.catalogVersion ||
            session.access !== grant || !Number.isFinite(now) || now < 0 || now >= grant.expiresAtSeconds) {
          throw new Error("ChatGPT model catalog cancelled");
        }
        return now;
      };
      const budget = (grant.expiresAtSeconds - checkCurrent()) * 1_000;
      const operation = new AbortController();
      const abort = () => operation.abort();
      signal?.addEventListener("abort", abort, { once: true });
      // The loader already enforces a response timeout. A sooner grant expiry
      // must also stop the wait, even if the request adapter ignores abort.
      const timer = budget <= CHATGPT_PLAN_CATALOG_TIMEOUT_MS
        ? setTimeout(() => {
            discardAccess(session, grant);
            abort();
          }, Math.max(1, Math.ceil(budget)))
        : undefined;
      try {
        const models = await loadCatalog(transport, operation.signal);
        checkCurrent();
        if (operation.signal.aborted) throw new Error("ChatGPT model catalog cancelled");
        session.allowedModels = new Set(models.map(model => model.slug));
        return models;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
    },
    /**
     * One turn in the currently verified session. The caller must inject I/O
     * and explicitly accept that the server does not enforce an output cap.
     */
    async exchangeAuthorizedText(input: TextInput, request: TextRequest, caller: AbortSignal) {
      if (input.requireServerOutputCap !== false) {
        throw new Error("ChatGPT plan does not enforce a server output cap");
      }
      const session = current;
      const grant = session?.access;
      const nowSeconds = session?.nowSeconds;
      const model = input.model;
      if (!session?.identity || !grant || !nowSeconds || session.consent.aborted || caller.aborted ||
          !session.allowedModels?.has(model) || session.activeText ||
          !grant.scopes.includes("chatgpt.tokens.use.direct") || !grant.scopes.includes("resource.invoke")) {
        throw new Error("ChatGPT text authorization unavailable");
      }
      const operation = new AbortController();
      const checkCurrent = () => {
        const now = nowSeconds();
        observeExpiry(session, grant, now);
        if (current !== session || session.activeText !== operation || session.consent.aborted ||
            caller.aborted || operation.signal.aborted || session.access !== grant ||
            !session.allowedModels?.has(model) || !Number.isFinite(now) || now < 0 || now >= grant.expiresAtSeconds) {
          throw new Error("ChatGPT text authorization unavailable");
        }
        return now;
      };
      session.activeText = operation;
      const abort = () => operation.abort();
      caller.addEventListener("abort", abort, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const authorizationBudgetMs = (grant.expiresAtSeconds - checkCurrent()) * 1_000;
        // The text reader already enforces a 60-second timeout; use a shorter
        // timer only if this grant expires before that timeout.
        if (authorizationBudgetMs <= 60_000) {
          timer = setTimeout(() => discardAccess(session, grant), Math.max(1, Math.ceil(authorizationBudgetMs)));
        }
        const text = await exchangeChatGptPlanTextTurn({
          model, messages: input.messages, grantedScopes: grant.scopes, requireServerOutputCap: false,
        }, async (body, signal) => {
          checkCurrent();
          const response = await request(RESPONSES_URL, {
            method: "POST",
            headers: { Accept: "text/event-stream", "Content-Type": "application/json",
              Authorization: "Bearer " + grant.accessToken },
            credentials: "omit", redirect: "error", cache: "no-store", body, signal,
          });
          try {
            checkCurrent();
            if (signal.aborted || response.redirected !== false || response.url !== RESPONSES_URL) throw new Error();
          } catch {
            if (response.body) {
              try { void response.body.cancel().catch(() => undefined); } catch { /* No adapter details. */ }
            }
            throw new Error("ChatGPT text transport unavailable");
          }
          return response;
        }, operation.signal);
        checkCurrent();
        return text;
      } finally {
        clearTimeout(timer);
        caller.removeEventListener("abort", abort);
        if (session.activeText === operation) session.activeText = undefined;
      }
    },
  };
}
