import { importedModelDeletion } from "../utilities/imported-model-deletion";

const folder = "file:///test/documents/";
const key = "Sample (local)";
const uri = folder + "local-models/1760000000000-f1ab-sample.gguf";
const current = { busy: false, modelFiles: { [key]: uri } };

test("only the shown app-owned import can be removed", () => {
  expect(importedModelDeletion(key, uri, folder, current)).toEqual({ uri });
  const unrelated = folder + "local-models/not-an-import.gguf";
  expect(importedModelDeletion(key, unrelated, folder, { ...current, modelFiles: { [key]: unrelated } }))
    .toEqual({ refusal: "unsupported" });
  expect(importedModelDeletion(key, uri, null, current)).toEqual({ refusal: "unsupported" });
});

test("rejects a stale confirmation when selection, busy state or the path changed", () => {
  expect(importedModelDeletion(key, uri, folder, { ...current, modelKey: key })).toEqual({ refusal: "changed" });
  expect(importedModelDeletion(key, uri, folder, { ...current, busy: true })).toEqual({ refusal: "changed" });
  expect(importedModelDeletion(key, uri, folder, { ...current, modelFiles: {} })).toEqual({ refusal: "changed" });
  expect(importedModelDeletion(key, uri, folder, { ...current, modelFiles: { [key]: uri + "-new" } }))
    .toEqual({ refusal: "changed" });
});

test("keeps a file referenced elsewhere in the library", () => {
  expect(importedModelDeletion(key, uri, folder, { ...current, projectorFiles: { projector: uri } }))
    .toEqual({ refusal: "shared" });
  expect(importedModelDeletion(key, uri, folder, { ...current, modelFiles: { [key]: uri, second: uri } }))
    .toEqual({ refusal: "shared" });
});
