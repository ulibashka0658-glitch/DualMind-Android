import assert from "node:assert/strict";
import { test } from "node:test";
import { createDictationSubmission, createLegacyDictationLifetime } from "../../utilities/dictation-submission.ts";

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

test("an abandoned permission cannot claim the mic, even after a new foreground attempt", () => {
  const lifetime = createLegacyDictationLifetime();
  assert.equal(lifetime.begin(), null);
  lifetime.resume();
  const old = lifetime.begin();
  assert.ok(old);
  assert.equal(lifetime.begin(), null);
  assert.equal(lifetime.suspend(), false);
  lifetime.resume();
  const fresh = lifetime.begin();
  assert.ok(fresh);
  assert.equal(lifetime.isPending(old), false);
  assert.equal(lifetime.release(old), false);
  assert.equal(lifetime.claim(old), false);
  assert.equal(lifetime.claim(fresh), true);
  assert.equal(lifetime.begin(), null);
  assert.equal(lifetime.owns(), true);
  assert.equal(lifetime.suspend(), true);
  assert.equal(lifetime.owns(), false);
  assert.equal(lifetime.suspend(), false);
});
