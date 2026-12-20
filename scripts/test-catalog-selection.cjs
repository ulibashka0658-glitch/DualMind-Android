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
for (const [label, target, info, single, reattach] of [
  ["missing model", model, { exists: false }, false, false],
  ["missing projector", projector, { exists: false }, false, true],
  ["missing standalone model", model, { exists: false }, true, true],
  ["empty model", model, { exists: true, size: 0 }, true, false],
  ["invalid projector size", projector, { exists: true, size: -1 }, false, false],
  ["directory", projector, { exists: true, size: 16, isDirectory: true }, false, false],
]) {
  test("native validation before catalog writes: " + label, async () => {
    const f = fixture(["other"]);
    if (single) f.ctx.projectorUrl = f.ctx.projectorFilePath = undefined;
    const locks = f.ctx.activeTransfers;
    const imported = f.ctx.nativeDownloads.importCompleted;
    const files = new Map();
    f.ctx.nativeDownloads.importCompleted = async key => {
      const uri = await imported(key);
      files.set(uri, { exists: true, size: 16 });
      if (uri === target) {
        // A competing delete finishes before the native result reaches JS.
        locks.add(uri);
        await Promise.resolve();
        files.set(uri, info);
        locks.delete(uri);
      }
      return uri;
    };
    f.ctx.FileSystem.getInfoAsync = async uri => {
      assert.ok(locks.has(model) && (single || locks.has(projector)));
      assert.deepEqual(f.writes, []);
      return files.get(uri);
    };
    await f.run(reattach);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.errors, ["Imported file missing or invalid"]);
  });
}

// Exercise the actual inline library button, including locks acquired after render.
const button = source.indexOf("(modelKey === key && ready)}");
const from = source.indexOf("onPress={", button);
const to = source.indexOf("}\n", from);
assert.ok(button >= 0 && from > button && to > from);
const press = source.slice(from + "onPress={".length, to);
for (const [label, lock, expected] of [
  ["model URI shared under another key", model, []],
  ["projector URI", projector, []],
  ["independent transfer", "file:///native/39.gguf", [["p", "alias"], ["m", "alias"]]],
  ["free", null, [["p", "alias"], ["m", "alias"]]],
]) {
  test("library selection: " + label, () => {
    const { ctx, writes } = fixture();
    const library = { busy: false, modelFiles: { alias: model }, projectorFiles: { alias: projector } };
    const choose = runInNewContext(press, { ...ctx, ...library, key: "alias",
      currentLibrary: { current: library }, deletingRef: { current: false } });
    if (lock) ctx.activeTransfers.add(lock);
    choose();
    assert.deepEqual(writes, expected);
    assert.deepEqual([...ctx.activeTransfers], lock ? [lock] : []);
  });
}
test("library rechecks the latest binding and clears the previous projector on retry", () => {
  const { ctx, writes } = fixture([model]);
  const currentLibrary = { current: { busy: false, modelFiles: { a: "old" }, projectorFiles: {} } };
  const choose = runInNewContext(press, { ...ctx, ...currentLibrary.current, key: "a",
    currentLibrary, deletingRef: { current: false } });
  currentLibrary.current = { ...currentLibrary.current, modelFiles: { a: model } };
  choose();
  assert.deepEqual(writes, []);
  ctx.activeTransfers.delete(model);
  choose();
  assert.deepEqual(writes, [["p", undefined], ["m", "a"]]);
});
