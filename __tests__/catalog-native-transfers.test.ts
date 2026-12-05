import { catalogNativeKey, forgetCatalogNativeTransfers, prepareCatalogNativeTransfer } from "../utilities/catalog-native-transfers";

const model = "https://huggingface.co/example/resolve/main/q.gguf";
const projector = "https://huggingface.co/example/resolve/main/p.gguf";
const item = "example:Q4";
const modelKey = catalogNativeKey(item, model);
const projectorKey = catalogNativeKey(item, projector, true);

it("uses the established native keys for the exact catalog variant and projector", async () => {
  expect(modelKey).toBe(JSON.stringify([item, model, false]));
  expect(projectorKey).toBe(JSON.stringify([item, projector, true]));
  const cancel = jest.fn(async (_key: string) => true);
  await forgetCatalogNativeTransfers(cancel, item, model, projector);
  expect(cancel.mock.calls).toEqual([[modelKey], [projectorKey]]);
});

it("does not forget the projector if cancellation of the primary job fails", async () => {
  const cancel = jest.fn(async (_key: string) => false);
  await expect(forgetCatalogNativeTransfers(cancel, item, model, projector)).rejects.toThrow("could not be removed");
  expect(cancel.mock.calls).toEqual([[modelKey]]);
});

it("leaves other variants alone and does not recreate a removed job on reattach", async () => {
  const other = catalogNativeKey("example:Q8", model);
  const knownJobs = new Map([[modelKey, "completed"], [projectorKey, "completed"], [other, "waiting"]]);
  const enqueue = jest.fn(async (_key: string, _url: string, _name: string) => "43");
  await forgetCatalogNativeTransfers(async key => { knownJobs.delete(key); return true; }, item, model, projector);

  const observed = await prepareCatalogNativeTransfer(enqueue, item, model, "q.gguf", false, true);
  expect(knownJobs.has(observed)).toBe(false);
  expect(knownJobs.get(other)).toBe("waiting");
  expect(enqueue).not.toHaveBeenCalled();
});

it("reattaches to an existing primary job without changing its id or state", async () => {
  const jobs = new Map([[modelKey, { id: "42", state: "pending" }]]);
  const enqueue = jest.fn(async (_key: string, _url: string, _name: string) => "43");
  const observed = await prepareCatalogNativeTransfer(enqueue, item, model, "q.gguf", false, true);
  expect(jobs.get(observed)).toEqual({id: "42", state: "pending"});
  expect(enqueue).not.toHaveBeenCalled();
});

it("can still start a manual download and finish the projector after a resumed primary job", async () => {
  const enqueue = jest.fn(async (_key: string, _url: string, _name: string) => "43");
  await expect(prepareCatalogNativeTransfer(enqueue, item, model, "q.gguf", false, false)).resolves.toBe(modelKey);
  await expect(prepareCatalogNativeTransfer(enqueue, item, projector, "p.gguf", true, true)).resolves.toBe(projectorKey);
  expect(enqueue.mock.calls).toEqual([[modelKey, model, "q.gguf"], [projectorKey, projector, "p.gguf"]]);
});
