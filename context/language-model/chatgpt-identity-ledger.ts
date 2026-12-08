/**
 * Isolated SQLite prototype for verified sign-in metadata, not OAuth tokens.
 * The caller supplies a dedicated DB and awaits begin/cancel at the transition.
 * A write linearizes at its SQL statement, not at Promise resolution.
 * False means a successful SQL statement matched no pending revision. Database
 * errors (including SQLITE_BUSY) reject; this adapter never retries writes.
 */
type SqlValue = string | number;
type Identity = { issuer: string; clientId: string; subject: string };
type Database = {
  execAsync(sql: string): Promise<void>;
  getFirstAsync<T>(sql: string, ...params: SqlValue[]): Promise<T | null>;
  runAsync(sql: string, ...params: SqlValue[]): Promise<{ changes: number }>;
};

export async function createChatGptIdentityLedger(db: Database) {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS chatgpt_identity_ledger (
      slot INTEGER PRIMARY KEY CHECK (slot = 1),
      revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
      pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
      issuer TEXT, client_id TEXT, subject TEXT
    );
    INSERT OR IGNORE INTO chatgpt_identity_ledger (slot, revision, pending) VALUES (1, 0, 0);
  `);
  function checkedRevision(revision: number) {
    if (!Number.isSafeInteger(revision) || revision <= 0) throw new Error("Invalid sign-in revision");
    return revision;
  }
  return {
    // Call once at startup, only when this process owns the sign-in flow and
    // no earlier owner can still be active. Opening another handle is not recovery.
    async recoverInterruptedAttempt() {
      const result = await db.runAsync(`
        UPDATE chatgpt_identity_ledger SET pending = 0 WHERE slot = 1 AND pending = 1
      `);
      return result.changes === 1;
    },
    async begin() {
      const row = await db.getFirstAsync<{ revision: number }>(`
        UPDATE chatgpt_identity_ledger SET revision = revision + 1, pending = 1
        WHERE slot = 1 AND revision < 9007199254740991 RETURNING revision
      `);
      if (!row) throw new Error("Unable to start a sign-in revision");
      return checkedRevision(row.revision);
    },
    async cancel(revision: number) {
      const result = await db.runAsync(`
        UPDATE chatgpt_identity_ledger SET pending = 0
        WHERE slot = 1 AND revision = ? AND pending = 1
      `, checkedRevision(revision));
      return result.changes === 1;
    },
    async commit(revision: number, { issuer, clientId, subject }: Identity) {
      const result = await db.runAsync(`
        UPDATE chatgpt_identity_ledger SET pending = 0, issuer = ?, client_id = ?, subject = ?
        WHERE slot = 1 AND revision = ? AND pending = 1
      `, issuer, clientId, subject, checkedRevision(revision));
      return result.changes === 1;
    },
    read() {
      return db.getFirstAsync<Identity>(`
        SELECT issuer, client_id AS clientId, subject FROM chatgpt_identity_ledger
        WHERE slot = 1 AND issuer IS NOT NULL
      `);
    },
  };
}
