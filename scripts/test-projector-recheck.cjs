// Run from the repository root with node --test scripts/test-projector-recheck.cjs.
// Exercise the JS-compatible handler directly, without mounting React or touching device storage.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const source = readFileSync("app/download.tsx", "utf8");
const start = source.indexOf("const deleteModel = () =>");
const end = source.indexOf("const selectModel =", start);
assert.ok(start >= 0 && end > start, "Cannot locate the catalog deletion handler");
const model = "file:///native/37.gguf";
const projector = "file:///native/38.gguf";

async function simulate(change, duringCancel = false) {
  const snapshot = { currentKey: "a", modelKey: undefined, projectorKey: undefined, modelFiles: { a: model }, projectorFiles: { a: projector }, busy: false };
  const latestCatalog = { current: snapshot };
  const mountedRef = { current: true };
  const activeKeyRef = { current: null };
  const activeTransfers = new Set();
  const deleted = [];
  const errors = [];
  let confirm;
  function rerender() {
    latestCatalog.current = structuredClone(snapshot);
    change(latestCatalog.current, mountedRef);
  }
  const setFiles = field => update => { latestCatalog.current[field] = update(latestCatalog.current[field]); };
  runInNewContext(source.slice(start, end) + "\ndeleteModel();", {
    ...snapshot, latestCatalog, mountedRef, activeKeyRef, activeTransfers,
    modelFilePath: "file:///expo/model", projectorFilePath: "file:///expo/projector",
    useNative: duringCancel, nativeDownloads: {}, modelUrl: "", projectorUrl: "",
    forgetCatalogNativeTransfers: async () => { await Promise.resolve(); rerender(); },
    setModelFiles: setFiles("modelFiles"), setProjectorFiles: setFiles("projectorFiles"),
    Alert: { alert: (_, __, buttons) => { if (buttons) confirm = buttons[1].onPress; } },
    console: { error: (...args) => errors.push(args) },
    FileSystem: { deleteAsync: async uri => {
      deleted.push(uri);
      await Promise.resolve();
      if (!duringCancel && uri === model) rerender();
    } },
  });
  confirm();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, []);
  assert.equal(activeKeyRef.current, null);
  assert.equal(activeTransfers.size, 0);
  return { deleted, state: latestCatalog.current };
}

test("unshared files are removed and their bindings cleared", async () => {
  const { deleted, state } = await simulate(() => {});
  assert.deepEqual(deleted, [model, projector]);
  assert.equal(state.modelFiles.a, undefined);
  assert.equal(state.projectorFiles.a, undefined);
});
for (const field of ["projectorFiles", "modelFiles"]) {
  test("new " + field + " reference during model deletion preserves projector", async () => {
    const { deleted, state } = await simulate(s => { s[field].b = projector; });
    assert.deepEqual(deleted, [model]);
    assert.equal(state[field].b, projector);
    assert.equal(state.projectorFiles.a, projector);
    assert.equal(state.modelFiles.a, undefined);
  });
}
test("a new reference during native cancellation blocks both deletes", async () => {
  const { deleted } = await simulate(s => { s.projectorFiles.b = projector; }, true);
  assert.deepEqual(deleted, []);
});
for (const [label, change] of Object.entries({
  busy: s => { s.busy = true; },
  modelSelected: s => { s.modelKey = "a"; },
  modelReplaced: s => { s.modelFiles.a = "file:///new-model"; },
  selected: s => { s.projectorKey = "a"; },
  replaced: s => { s.projectorFiles.a = "file:///replacement"; },
  unmounted: (_, mounted) => { mounted.current = false; },
  switched: s => { s.currentKey = "b"; },
})) {
  test(label + " during model deletion stops projector deletion", async () => {
    const { deleted } = await simulate(change);
    assert.deepEqual(deleted, [model]);
  });
}

test("a new reference to the model during native cancellation prevents deletion", async () => {
  const { deleted, state } = await simulate(s => { s.modelFiles.b = model; }, true);
  assert.deepEqual(deleted, []);
  assert.equal(state.modelFiles.a, model);
  assert.equal(state.modelFiles.b, model);
});

test("a new unrelated reference does not block cleanup", async () => {
  const { deleted, state } = await simulate(s => { s.projectorFiles.b = "file:///other"; });
  assert.deepEqual(deleted, [model, projector]);
  assert.equal(state.projectorFiles.b, "file:///other");
});
