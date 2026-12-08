import { createChatGptIdentityLedger } from "./chatgpt-identity-ledger";

export async function runChatGptLedgerQa(platform: string, appId?: string | null) {
  if (platform !== "android" || appId !== "com.danemadsen.maid.qa") {
    throw new Error("Sign-in storage check is Android QA only");
  }
  const sqlite = await import("expo-sqlite");
  const db = await sqlite.openDatabaseAsync(":memory:", { useNewConnection: true });
  const fixture = (subject: string) => ({ issuer: "https://fixture.invalid", clientId: "qa-fixture", subject });
  try {
    const ledger = await createChatGptIdentityLedger(db);
    const stale = await ledger.begin();
    const latest = await ledger.begin();
    const latestSaved = await ledger.commit(latest, fixture("new"));
    const staleRejected = !(await ledger.commit(stale, fixture("old")));
    const interrupted = await ledger.begin();
    const recovered = await ledger.recoverInterruptedAttempt();
    const interruptedRejected = !(await ledger.commit(interrupted, fixture("interrupted")));
    const latestPreserved = (await ledger.read())?.subject === "new";
    return {
      passed: latestSaved && staleRejected && recovered && interruptedRejected && latestPreserved,
      latestSaved, staleRejected, interruptedRejected: recovered && interruptedRejected, latestPreserved,
    };
  } finally {
    await db.closeAsync();
  }
}
