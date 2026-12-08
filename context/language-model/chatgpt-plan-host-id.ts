const UUID_HOST = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const isChatGptPlanHostId = (value: unknown): value is string =>
  typeof value === "string" && UUID_HOST.exec(value)?.[0] === value;

type HostStore = {
  read(): Promise<string | null>;
  write(id: string): Promise<void>;
  randomUUID(): string;
};

/** One local installation ID, not an account identifier or credential. */
export function createChatGptPlanHostIdLoader(store: HostStore) {
  let pending: Promise<string> | undefined;
  async function load() {
    try {
      const current = await store.read();
      if (current !== null) {
        if (!isChatGptPlanHostId(current)) throw new Error();
        return current;
      }
      const id = "urn:uuid:" + store.randomUUID();
      if (!isChatGptPlanHostId(id)) throw new Error();
      await store.write(id);
      if (await store.read() !== id) throw new Error();
      return id;
    } catch {
      // Do not rotate or reveal a value when the backing store was unreadable.
      throw new Error("ChatGPT plan installation ID unavailable");
    }
  }

  return () => {
    pending ??= load().finally(() => { pending = undefined; });
    return pending;
  };
}
