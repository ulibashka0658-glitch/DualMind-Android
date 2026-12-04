import { openDatabaseAsync } from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { loadLocalMessages } from "@/utilities/local-db";

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(),
}));

test("loads share schema initialization and retry after a setup failure", async () => {
  const open = jest.mocked(openDatabaseAsync);
  const failed = {
    execAsync: jest.fn().mockRejectedValue(new Error("schema busy")),
    closeAsync: jest.fn().mockResolvedValue(undefined),
    getAllAsync: jest.fn(),
  };
  let schemaReady!: () => void;
  let schemaStarted!: () => void;
  const setup = new Promise<void>(resolve => { schemaReady = resolve; });
  const started = new Promise<void>(resolve => { schemaStarted = resolve; });
  const recovered = {
    execAsync: jest.fn(() => {
      schemaStarted();
      return setup;
    }),
    getAllAsync: jest.fn().mockResolvedValue([]),
  };
  open.mockResolvedValueOnce(failed as unknown as SQLiteDatabase);
  open.mockResolvedValueOnce(recovered as unknown as SQLiteDatabase);

  const first = loadLocalMessages();
  const alsoFirst = loadLocalMessages();
  await expect(Promise.allSettled([first, alsoFirst])).resolves.toEqual([
    expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ message: "schema busy" }) }),
    expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ message: "schema busy" }) }),
  ]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(failed.closeAsync).toHaveBeenCalledTimes(1);
  expect(failed.getAllAsync).not.toHaveBeenCalled();

  const later = loadLocalMessages();
  const alsoLater = loadLocalMessages();
  await started;
  expect(open).toHaveBeenCalledTimes(2);
  expect(recovered.getAllAsync).not.toHaveBeenCalled();

  schemaReady();
  await expect(Promise.all([later, alsoLater])).resolves.toEqual([{}, {}]);
  expect(recovered.execAsync).toHaveBeenCalledTimes(1);
  expect(recovered.getAllAsync).toHaveBeenCalledTimes(4);
});
