/** One explicit submission per recording; ignore recognizer results after sending. */
export function createDictationSubmission() {
  let submitted = false;
  return {
    reset() { submitted = false; },
    acceptsResults() { return !submitted; },
    submit(ready: boolean) {
      if (!ready || submitted) return false;
      submitted = true;
      return true;
    },
  };
}

/** Standard recognizer ownership, including permission results that arrive after leaving. */
export function createLegacyDictationLifetime() {
  let enabled = false;
  let pending: object | null = null;
  let owned = false;
  return {
    resume() { enabled = true; },
    begin() {
      if (!enabled || pending || owned) return null;
      pending = {};
      return pending;
    },
    isPending(attempt: object) { return pending === attempt; },
    release(attempt: object) {
      if (pending !== attempt) return false;
      pending = null;
      return true;
    },
    claim(attempt: object) {
      if (!enabled || pending !== attempt) return false;
      pending = null;
      owned = true;
      return true;
    },
    owns() { return owned; },
    finish() { owned = false; },
    suspend() {
      enabled = false;
      pending = null;
      const abort = owned;
      owned = false;
      return abort;
    },
  };
}
