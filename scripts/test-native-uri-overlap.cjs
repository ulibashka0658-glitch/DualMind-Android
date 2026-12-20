// Exercise the original deletion handler with simulated transfers and file storage.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const source = require("node:fs").readFileSync("app/download.tsx", "utf8");
const start = source.indexOf("const deleteModel = () =>");
const end = source.indexOf("const selectModel =", start);
assert.ok(start >= 0 && end > start);
const expo = "file:///expo/model.gguf", native = "file:///native/37.gguf";
const aux = "file:///native/38.gguf", other = "file:///native/39.gguf";
for (const [label, locks, expected, projector, failCancel] of [
  ["free", [], [native]], ["Expo path busy", [expo], []], ["native URI busy", [native], []],
  ["projector URI busy", [aux], [], aux],
  ["unrelated URI busy", [other], [native, aux], aux],
  ["native cancellation failed", [other], [], aux, true],
]) test(label, async () => {
  const snapshot = { currentKey: "a", modelKey: undefined, projectorKey: undefined,
    modelFiles: { a: native }, projectorFiles: projector ? { a: projector } : {}, busy: false };
  const deleted = [], errors = [], activeTransfers = new Set(locks);
  let confirm, held;
  require("node:vm").runInNewContext(source.slice(start, end) + "\ndeleteModel();", {
    ...snapshot, latestCatalog: { current: snapshot }, mountedRef: { current: true },
    activeKeyRef: { current: null }, activeTransfers, modelFilePath: expo, projectorFilePath: undefined,
    useNative: true, nativeDownloads: {}, modelUrl: "", projectorUrl: undefined,
    forgetCatalogNativeTransfers: async () => {
      held = new Set(activeTransfers);
      if (failCancel) throw new Error("cancel failed");
    },
    setModelFiles: fn => { snapshot.modelFiles = fn(snapshot.modelFiles); },
    setProjectorFiles: fn => { snapshot.projectorFiles = fn(snapshot.projectorFiles); },
    Alert: { alert: (_, __, buttons) => { if (buttons) confirm = buttons[1].onPress; } },
    console: { error: (...args) => errors.push(args) },
    FileSystem: { deleteAsync: async uri => { deleted.push(uri); } },
  });
  confirm();
  await new Promise(resolve => setImmediate(resolve));
  if (failCancel) {
    assert.equal(errors.length, 1);
    assert.equal(errors[0][1].message, "cancel failed");
  } else assert.deepEqual(errors, []);
  if (expected.length || failCancel) {
    assert.ok(held.has(native) && held.has(expo));
    if (projector) assert.ok(held.has(projector));
  } else assert.equal(held, undefined, "a conflict must block native cancellation");
  assert.deepEqual([...activeTransfers], locks);
  assert.deepEqual(deleted, expected);
});
