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
