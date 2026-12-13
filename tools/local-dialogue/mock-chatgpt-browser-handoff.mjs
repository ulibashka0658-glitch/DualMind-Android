// Offline fixture only. launch is a synthetic adapter, not an Android browser API.
// deadline is the bound attempt's original cutoff, not a new timer per press.
export function createMockBrowserHandoff({ attempt, launch, now, deadline, schedule }) {
  let phase = "ready";
  let route = false;
  let active = false;
  let stopTimer = () => {};

  function cancel() {
    if (phase === "closed") return;
    phase = "closed";
    stopTimer();
    attempt.cancel();
  }

  function live() {
    if (now() >= deadline) cancel();
    return phase !== "closed";
  }

  if (live()) stopTimer = schedule(cancel, deadline - now());

  return {
    setRouteFocused(next) {
      route = next;
      if (!next) cancel();
    },
    setAppActive(next) {
      active = next;
      if (!next && phase === "ready") cancel();
    },
    openFromPress() {
      if (!live() || phase !== "ready" || !route || !active) return false;
      phase = "opening"; // Reserve synchronously; the adapter may reenter.
      try {
        launch(attempt.authorizationUrl, opened => {
          if (!live() || phase !== "opening") return;
          if (opened === true) phase = "open";
          else cancel();
        });
      } catch {
        cancel();
        return false;
      }
      return phase !== "closed"; // A dispatch is not confirmation of opening.
    },
    browserDismissed() {
      if (phase === "opening" || phase === "open") cancel();
    },
    receiveCallback(url) {
      if (!live() || phase !== "open") return;
      phase = "validating";
      try {
        const accepted = attempt.completeForExchange(url);
        if (!live() || phase !== "validating" || !accepted.isCurrent()) return;
        phase = "consumed";
        return accepted; // Nothing exchanges this result in the fixture.
      } catch {
        if (phase === "validating") phase = "open";
        // Never log input or exception details from the callback.
      }
    },
    cancel,
  };
}
