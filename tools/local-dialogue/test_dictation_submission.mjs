import assert from "node:assert/strict";
import { test } from "node:test";
import { createDictationSubmission } from "../../utilities/dictation-submission.ts";

test("sending a dictation rejects duplicate taps and late transcripts", () => {
  const state = createDictationSubmission();
  assert.equal(state.acceptsResults(), true);
  assert.equal(state.submit(true), true);
  assert.equal(state.submit(true), false);
  assert.equal(state.acceptsResults(), false);
  state.reset();
  assert.equal(state.acceptsResults(), true);
  assert.equal(state.submit(true), true);
});

test("a not-ready model cannot consume the draft submission", () => {
  const state = createDictationSubmission();
  assert.equal(state.submit(false), false);
  assert.equal(state.acceptsResults(), true);
  assert.equal(state.submit(true), true);
});
