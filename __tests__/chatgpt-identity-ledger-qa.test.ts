import { openDatabaseAsync } from "expo-sqlite";
import { createChatGptIdentityLedger } from "../context/language-model/chatgpt-identity-ledger";
import { runChatGptLedgerQa } from "../context/language-model/chatgpt-identity-ledger-qa";

jest.mock("expo-sqlite", () => ({ openDatabaseAsync: jest.fn() }));
jest.mock("../context/language-model/chatgpt-identity-ledger", () => ({ createChatGptIdentityLedger: jest.fn() }));

const open = jest.mocked(openDatabaseAsync);
const init = jest.mocked(createChatGptIdentityLedger);

beforeEach(() => { jest.resetAllMocks(); });

test.each([["android", "com.danemadsen.maid"], ["ios", "com.danemadsen.maid.qa"]])(
  "non-QA target %s/%s cannot open the fixture database", async (platform, appId) => {
    await expect(runChatGptLedgerQa(platform, appId)).rejects.toThrow("Android QA only");
    expect(open).not.toHaveBeenCalled();
  },
);

test("QA returns booleans only and closes the isolated memory connection", async () => {
  const closeAsync = jest.fn(async () => {});
  open.mockResolvedValue({ closeAsync } as never);
  const begin = jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(3);
  const commit = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  init.mockResolvedValue({
    begin, commit, cancel: jest.fn(),
    recoverInterruptedAttempt: async () => true,
    read: async () => ({ issuer: "unused", clientId: "unused", subject: "new" }),
  });
  await expect(runChatGptLedgerQa("android", "com.danemadsen.maid.qa")).resolves.toEqual({
    passed: true, latestSaved: true, staleRejected: true, interruptedRejected: true, latestPreserved: true,
  });
  expect(open).toHaveBeenCalledWith(":memory:", { useNewConnection: true });
  expect(closeAsync).toHaveBeenCalledTimes(1);
});

test("a database error is not reported as success and still closes the connection", async () => {
  const closeAsync = jest.fn(async () => {});
  open.mockResolvedValue({ closeAsync } as never);
  init.mockRejectedValue(new Error("Fixture error"));
  await expect(runChatGptLedgerQa("android", "com.danemadsen.maid.qa")).rejects.toThrow("Fixture error");
  expect(closeAsync).toHaveBeenCalledTimes(1);
});
