import { createChatGptPlanHostIdLoader, isChatGptPlanHostId } from "../context/language-model/chatgpt-plan-host-id";

const uuid = "12345678-1234-4222-8333-123456789abc";
const id = "urn:uuid:" + uuid;

test("persists one installation ID before returning it, reusing it after loader recreation", async () => {
  let saved: string | null = null;
  let writes = 0;
  let draws = 0;
  const store = {
    read: async () => saved,
    write: async (value: string) => { saved = value; writes++; },
    randomUUID: () => { draws++; return uuid; },
  };
  const load = createChatGptPlanHostIdLoader(store);
  expect(await Promise.all([load(), load(), load()])).toEqual([id, id, id]);
  expect(await createChatGptPlanHostIdLoader(store)()).toBe(id);
  expect([writes, draws]).toEqual([1, 1]);
});

test("does not overwrite an invalid existing identifier", async () => {
  let writes = 0;
  const load = createChatGptPlanHostIdLoader({
    read: async () => id + "\n",
    write: async () => { writes++; },
    randomUUID: () => uuid,
  });
  await expect(load()).rejects.toThrow("installation ID unavailable");
  expect(writes).toBe(0);
});

test("does not return an ID when writes fail or readback does not confirm it", async () => {
  const base = { read: async () => null, randomUUID: () => uuid };
  await expect(createChatGptPlanHostIdLoader({
    ...base, write: async () => { throw new Error("native details"); },
  })()).rejects.toThrow("installation ID unavailable");
  await expect(createChatGptPlanHostIdLoader({
    ...base, write: async () => {},
  })()).rejects.toThrow("installation ID unavailable");
});

test("read failures do not create an alternate ID; a later healthy read can retry", async () => {
  let available = false;
  let draws = 0;
  const load = createChatGptPlanHostIdLoader({
    async read() { if (!available) throw new Error("locked"); return id; },
    async write() { throw new Error("unexpected write"); },
    randomUUID: () => { draws++; return uuid; },
  });
  await expect(load()).rejects.toThrow("installation ID unavailable");
  available = true;
  expect(await load()).toBe(id);
  expect(draws).toBe(0);
});

test("accepts only canonical opaque UUIDv4 identifiers", () => {
  expect(isChatGptPlanHostId(id)).toBe(true);
  for (const value of [null, uuid, id + "\n", id.replace("-4222-", "-1222-"), id.replace("-8333-", "-3333-")]) {
    expect(isChatGptPlanHostId(value)).toBe(false);
  }
});

test("reuses the persisted ID after a write reports failure after committing", async () => {
  let saved: string | null = null;
  let writes = 0;
  let draws = 0;
  const load = createChatGptPlanHostIdLoader({
    read: async () => saved,
    write: async value => {
      writes++;
      saved = value;
      throw new Error("storage reported an ambiguous outcome");
    },
    randomUUID: () => { draws++; return uuid; },
  });
  await expect(load()).rejects.toThrow("installation ID unavailable");
  expect(await load()).toBe(id);
  expect([writes, draws]).toEqual([1, 1]);
});

test("rejects malformed generator output before any write", async () => {
  let writes = 0;
  const load = createChatGptPlanHostIdLoader({
    read: async () => null,
    write: async () => { writes++; },
    randomUUID: () => uuid.toUpperCase(),
  });
  await expect(load()).rejects.toThrow("installation ID unavailable");
  expect(writes).toBe(0);
});
