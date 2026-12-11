/** One local check per QA launch, without depending on Android timer delivery. */
export function createLocalRsaDispatch(
  verify: (signal: AbortSignal) => Promise<void>,
  report: (phase: "dispatch" | "failed") => void,
) {
  let launched = false;

  return function start() {
    const controller = new AbortController();
    // An effect replay can clean up synchronously before this microtask runs.
    void Promise.resolve().then(async () => {
      if (launched || controller.signal.aborted) return;
      launched = true;
      report("dispatch");
      try {
        await verify(controller.signal);
      } catch {
        if (!controller.signal.aborted) report("failed");
      }
    });
    return () => controller.abort();
  };
}
