export const catalogNativeKey = (catalogKey: string, url: string, projector = false) =>
  JSON.stringify([catalogKey, url, projector]);

/** Forget the Android jobs before removing the copies from the library so
 * reopening the card cannot automatically import those copies again. */
export async function forgetCatalogNativeTransfers(
  cancel: (key: string) => Promise<boolean>,
  catalogKey: string,
  modelUrl: string,
  projectorUrl?: string,
): Promise<void> {
  const keys = [catalogNativeKey(catalogKey, modelUrl)];
  if (projectorUrl) keys.push(catalogNativeKey(catalogKey, projectorUrl, true));
  for (const key of keys) {
    if (await cancel(key) !== true) throw new Error("Android download record could not be removed");
  }
}

export async function prepareCatalogNativeTransfer(
  enqueue: (key: string, url: string, filename: string) => Promise<string>,
  catalogKey: string,
  url: string,
  filename: string,
  projector: boolean,
  reattach: boolean,
): Promise<string> {
  const key = catalogNativeKey(catalogKey, url, projector);
  // A reattach may arrive after an explicit deletion. It can observe a
  // primary job, but must never create a new primary transfer.
  if (!reattach || projector) await enqueue(key, url, filename);
  return key;
}
