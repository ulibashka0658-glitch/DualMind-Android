export type LoopbackBrowserQaBridge = {
  start(): Promise<string>;
  finish(): Promise<boolean>;
};

export async function launchLoopbackBrowserQa(
  bridge: LoopbackBrowserQaBridge, open: (url: string) => Promise<unknown>, live: () => boolean,
): Promise<void> {
  const url = await bridge.start();
  try {
    const match = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/qa-start\/[a-f0-9]{32}$/.exec(url);
    const port = match ? Number(match[1]) : 0;
    if (!match || match[0] !== url || port < 1024 || port > 65535) throw new Error("Invalid local QA URL");
    if (!live()) throw new Error("QA screen closed");
    await open(url);
    if (!live()) throw new Error("QA screen closed");
  } catch (error) {
    try { await bridge.finish(); } catch { /* Preserve original failure; native timeout still applies. */ }
    throw error;
  }
}
