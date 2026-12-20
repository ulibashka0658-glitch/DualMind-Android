// Node 24. Run from repository root. No network, Android device or storage access.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { stripTypeScriptTypes } = require("node:module");
const { runInNewContext } = require("node:vm");
const source = require("node:fs").readFileSync("app/download.tsx", "utf8");
function handler(name) {
  const start = source.indexOf("const " + name + " = ");
  const end = source.indexOf("\n  };", start);
  assert.ok(start >= 0 && end > start);
  return stripTypeScriptTypes(source.slice(start, end + 5)) + "\n" + name;
}
const select = handler("selectModel"), download = handler("downloadModel");
const model = "file:///native/37.gguf", projector = "file:///native/38.gguf";
const expo = "file:///expo/model", aux = "file:///expo/projector";
const noop = () => {};
function fixture(locks = [], useNative = true) {
  const activeTransfers = new Set(locks), writes = [], errors = [], duringProjector = [];
  const ctx = {
    activeTransfers, activeKeyRef: { current: null }, mountedRef: { current: true },
    modelFilePath: expo, projectorFilePath: aux, currentKey: "a", modelFileName: "model",
    modelFiles: { a: model }, projectorFiles: { a: projector }, name: "test", tag: "v1",
    modelUrl: "https://example.invalid/model", projectorUrl: "https://example.invalid/projector",
    latestCatalog: { current: { currentKey: "a", busy: false } }, downloaded: false, useNative,
    pauseRequested: {}, pausePending: { current: null }, downloadRef: {}, projectorDownloadRef: {},
    setIsDownloading: noop, setProgress: noop, setNativeStatus: noop, setProjectorProgress: noop,
    setModelKey: key => writes.push(["m", key]), setProjectorKey: key => writes.push(["p", key]),
    setModelFiles: fn => writes.push(["M", fn({}).a]), setProjectorFiles: fn => writes.push(["P", fn({}).a]),
    Alert: { alert: noop }, console: { error: (_, e) => errors.push(e.message) },
    prepareCatalogNativeTransfer: async (_, __, ___, filename) => filename,
    nativeDownloads: {
      query: async key => {
        if (key === "projector") duringProjector.push(activeTransfers.has(model));
        return { state: "completed" };
      },
      importCompleted: async key => key === "model" ? model : projector,
    },
    AsyncStorage: { getItem: async () => null, removeItem: noop },
    FileSystem: {
      documentDirectory: "file:///expo/", getInfoAsync: async () => ({ exists: true, size: 16 }),
      createDownloadResumable: (_, uri) => ({ downloadAsync: async () => ({ status: 200, uri }) }),
      EncodingType: { Base64: "base64" }, readAsStringAsync: async () => "R0dVRg==",
    },
  };
  return { ctx, writes, errors, duringProjector, run: async (reattach = false) => {
    await runInNewContext(download, ctx)(reattach);
    assert.deepEqual([...activeTransfers], locks);
    assert.equal(ctx.activeKeyRef.current, null);
  } };
}

for (const lock of [expo, aux, model, projector, null]) {
  test("select with lock " + lock, () => {
    const f = fixture(lock ? [lock] : []);
    runInNewContext(select, f.ctx)();
    assert.deepEqual(f.writes, lock ? [] : [["m", "a"], ["p", "a"]]);
  });
}
for (const lock of [model, projector]) {
  test("native import blocked by " + lock + " leaves both maps untouched", async () => {
    const f = fixture([lock]);
    await f.run();
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.duringProjector, lock === model ? [] : [true]);
    assert.deepEqual(f.errors, ["File is in use"]);
  });
}
for (const reattach of [false, true]) {
  test("hold native model through projector import, reattach=" + reattach, async () => {
    const f = fixture();
    await f.run(reattach);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.duringProjector, [true]);
    assert.deepEqual(f.writes, [["P", projector], ["M", model], ...(reattach ? [] : [["p", "a"], ["m", "a"]])]);
  });
}
test("Expo can publish its own reserved paths", async () => {
  const f = fixture([], false);
  await f.run();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.writes, [["P", aux], ["M", expo], ["p", "a"], ["m", "a"]]);
});
test("failed projector import releases model and preserves unrelated locks", async () => {
  const f = fixture(["other"]);
  f.ctx.nativeDownloads.importCompleted = async key => {
    if (key === "projector") throw new Error("import failed");
    return model;
  };
  await f.run();
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.errors, ["import failed"]);
});
