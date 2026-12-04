type LibraryState = {
  busy: boolean;
  modelKey?: string;
  modelFiles?: Record<string, string>;
  projectorFiles?: Record<string, string>;
};
type DeletionDecision = { uri: string } | { refusal: "changed" | "unsupported" | "shared" };

/** Recheck the file shown in the confirmation against the current library. */
export function importedModelDeletion(
  key: string, shownUri: string, documentDirectory: string | null, current: LibraryState,
): DeletionDecision {
  if (current.busy || current.modelKey === key || current.modelFiles?.[key] !== shownUri) {
    return { refusal: "changed" };
  }
  const folder = documentDirectory && documentDirectory + "local-models/";
  // importLocalFile supplies the numeric timestamp, random lowercase suffix and sanitized name.
  if (!key.endsWith(" (local)") || !folder || !shownUri.startsWith(folder)
      || !/^\d+-[a-z0-9]*-[A-Za-z0-9_.-]+$/.test(shownUri.slice(folder.length))) {
    return { refusal: "unsupported" };
  }
  if (Object.entries(current.modelFiles ?? {}).some(([k, uri]) => k !== key && uri === shownUri)
      || Object.values(current.projectorFiles ?? {}).includes(shownUri)) {
    return { refusal: "shared" };
  }
  return { uri: shownUri };
}
