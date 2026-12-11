import { createChatGptIdSignatureVerifier } from "./chatgpt-id-signature";
import { finishChatGptPlanIdentity } from "./chatgpt-oauth-finish";
import { createChatGptPlanModelCatalogLoader } from "./chatgpt-plan-model-catalog-loader";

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

type Session = {
  identity?: Identity;
  access?: PlanAccess;
  nowSeconds?: () => number;
  consent: AbortSignal;
  onRevoke: () => void;
  signIn: AbortController;
  catalog: Loader;
};

/**
 * In-memory gate for one explicitly approved account at a time.
 * The trusted caller owns the consent lifetime and provides I/O and signature
 * verification. An optional credential is held only in this session, never stored.
 */
export function createChatGptPlanCatalogSession() {
  let current: Session | null = null;
  const close = (session: Session) => {
    if (current === session) current = null;
    session.consent.removeEventListener("abort", session.onRevoke);
    session.identity = undefined;
    session.access = undefined;
    session.nowSeconds = undefined;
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
        signIn: new AbortController(), catalog: createChatGptPlanModelCatalogLoader(),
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
      const session = current;
      if (!session?.access || !session.nowSeconds) throw new Error("ChatGPT plan access unavailable");
      const nowSeconds = session.nowSeconds;
      const transport = createChatGptPlanModelTransport({
        nowSeconds() {
          const now = nowSeconds();
          if (session.access && Number.isFinite(now) && now >= session.access.expiresAtSeconds) {
            session.access = undefined;
            session.nowSeconds = undefined;
          }
          return now;
        },
        request,
        async readVerifiedCredential(identity, operation) {
          if (current !== session || session.consent.aborted || operation.aborted ||
              session.identity !== identity || !session.access) return null;
          return { identity, ...session.access };
        },
      });
      return loadCatalog(transport, signal);
    },
  };
}
