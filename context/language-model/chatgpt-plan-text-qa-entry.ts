export type LocalTextQaRunner = (signal: AbortSignal) => Promise<void>;

// The QA build replaces this inert stub before bundling; release never imports the fixture.
export function getLocalTextQaRunner(): LocalTextQaRunner | null {
  return null;
}
