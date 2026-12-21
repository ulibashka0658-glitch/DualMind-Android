// Node 24, from the repository root. Execute connectLlama and the provider effect
// together, substituting only their native, timer, and React dependencies.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { runInNewContext } = require("node:vm");
const read = file => readFileSync("context/language-model/" + file, "utf8");
const llama = read("llama.ts").replace(/^import .*$/gm, "").replace(/^export /gm, "");
const provider = read("index.tsx").replaceAll("\r\n", "\n");
const timing = provider.indexOf("const CONNECT_DELAY");
const session = provider.indexOf("interface Session", timing);
const start = provider.indexOf("useEffect(() => {\n    if (connection === undefined)");
const end = provider.indexOf("}, [definition, connection]);", start);
assert.ok(timing >= 0 && session > timing && start > session && end > start);
const script = stripTypeScriptTypes([
  llama, provider.slice(timing, session),
  "const definition = { connect: connectLlama };",
  "const mount = () => " + provider.slice(start, end) + "}, [definition, connection]);",
  "({ connectLlama, mount })",
].join("\n"));
const values = {
  modelKey: "a", modelFiles: { a: "model.gguf" }, parameters: {},
  projectorKey: "a", projectorFiles: { a: "projector.gguf" },
};
const initError = new Error("projector failed");
const releaseError = new Error("release failed");
const noop = () => {};
const ref = current => ({ current });

function setup(failRelease) {
  const calls = [], errors = [], timers = [];
  const releaseFailed = ref(false), releasedRef = ref(Promise.resolve());
  const releaseStarted = Promise.withResolvers(), resume = Promise.withResolvers();
  const api = runInNewContext(script, {
    values, Platform: { OS: "android" }, performance, atob,
    FileSystem: { EncodingType: {}, readAsStringAsync: async () => "R0dVRg==" },
    loadLlamaModelInfo: async () => ({}),
    initLlama: async () => {
      calls.push("load");
      return {
        initMultimodal: async () => { throw initError; },
        release: async () => {
          calls.push("release");
          releaseStarted.resolve();
          await resume.promise;
          if (failRelease) throw releaseError;
        },
      };
    },
    type: "Llama", connection: "test", useEffect: effect => effect(),
    setTimeout: fn => timers.push(fn), clearTimeout: noop,
    console: { log: noop, warn: noop, error: (_, error) => errors.push(error) },
    releaseFailed, releasedRef, setConnecting: noop, setSession: noop,
    activePrompt: ref(), stopping: ref(), stopRef: ref(false), activePromptAbort: ref(),
  });
  const start = () => {
    const cancel = api.mount();
    timers.shift()();
    return cancel;
  };
  return { ...api, calls, errors, start, releaseFailed, releasedRef, releaseStarted, resume };
}

for (const failRelease of [false, true]) {
  test("connectLlama preserves failure causes, release failed=" + failRelease, async () => {
    const f = setup(failRelease);
    f.resume.resolve();
    await assert.rejects(f.connectLlama(values), error => {
      if (failRelease) {
        assert.equal(error.initError, initError);
        assert.equal(error.releaseError, releaseError);
      } else {
        assert.equal(error, initError);
      }
      return true;
    });
    assert.deepEqual(f.calls, ["load", "release"]);
  });
  for (const cancelled of [false, true]) {
    test("provider retry, release failed=" + failRelease + ", cancelled=" + cancelled, async () => {
      const f = setup(failRelease);
      const cancel = f.start();
      await f.releaseStarted.promise;
      if (cancelled) {
        cancel();
        f.start(); // Queue another connection while the previous release is pending.
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(f.calls, ["load", "release"]);
      }
      f.resume.resolve();
      await f.releasedRef.current;
      if (!cancelled) {
        cancel();
        f.start();
        await f.releasedRef.current;
      }
      assert.equal(f.releaseFailed.current, failRelease);
      assert.deepEqual(f.calls, failRelease ? ["load", "release"] : ["load", "release", "load", "release"]);
      if (failRelease) {
        assert.equal(f.errors[0].initError, initError);
        assert.equal(f.errors[0].releaseError, releaseError);
        assert.match(f.errors[1].message, /Previous model release failed/);
      } else {
        assert.deepEqual(f.errors, [initError, initError]);
      }
    });
  }
}
