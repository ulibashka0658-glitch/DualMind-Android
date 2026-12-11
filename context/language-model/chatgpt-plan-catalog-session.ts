import { finishChatGptPlanIdentity } from "./chatgpt-oauth-finish";
import { createChatGptPlanModelCatalogLoader } from "./chatgpt-plan-model-catalog-loader";

type Finish = Parameters<typeof finishChatGptPlanIdentity>;
type Identity = Readonly<Parameters<Finish[3]["commitIdentity"]>[0]>;
type FinishAdapters = Omit<Finish[3], "commitIdentity">;
type Loader = ReturnType<typeof createChatGptPlanModelCatalogLoader>;
type CatalogResponse = ReturnType<Parameters<Loader["load"]>[0]>;

type Session = {
  identity?: Identity;
  consent: AbortSignal;
  onRevoke: () => void;
  signIn: AbortController;
  catalog: Loader;
};

/**
 * In-memory gate for one explicitly approved account at a time.
 * The trusted caller owns the consent lifetime and provides I/O and signature
 * verification. This gate saves no credentials and has no default transport.
 */
export function createChatGptPlanCatalogSession() {
  let current: Session | null = null;
  const close = (session: Session) => {
    if (current === session) current = null;
    session.consent.removeEventListener("abort", session.onRevoke);
    session.identity = undefined;
    session.signIn.abort();
    session.catalog.invalidate();
  };
  return {
    revoke() {
      if (current) close(current);
    },
    async finishSignIn(
      attempt: Finish[0], callbackUrl: string,
      consent: { approved: boolean; signal: AbortSignal },
      adapters: FinishAdapters, savedSubject?: string,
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
        const prepared: { identity?: Identity } = {};
        const result = await finishChatGptPlanIdentity(attempt, callbackUrl, session.signIn.signal, {
          ...adapters,
          commitIdentity(identity) {
            prepared.identity = Object.freeze({ ...identity });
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
        return result;
      } catch (error) {
        close(session);
        throw error;
      }
    },
    async loadCatalog(open: (identity: Identity, signal: AbortSignal) => CatalogResponse, signal?: AbortSignal) {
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
    },
  };
}
