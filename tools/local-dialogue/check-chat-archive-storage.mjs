import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { retainArchivedMappings } from "../../utilities/archived-mappings.ts";

test("clearing active chats preserves archived messages and images across a SQLite reopen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dualmind-chat-test-"));
  const file = join(dir, "messages.db");
  let sql;
  // Supply Expo's async interface, but run the application's own SQL on a real
  // disposable SQLite file. No Android database or user data is accessed.
  const adapter = "data:text/javascript," + encodeURIComponent(`
    import { DatabaseSync } from "node:sqlite";
    const opened = new Set();
    export function closeFixtureConnections() {
      for (const sql of opened) sql.close();
      opened.clear();
    }
    export async function openDatabaseAsync() {
      const sql = new DatabaseSync(${JSON.stringify(file)});
      opened.add(sql);
      return {
        async execAsync(statement) { sql.exec(statement); },
        async runAsync(statement, params) { return sql.prepare(statement).run(...params); },
        async getAllAsync(statement) { return sql.prepare(statement).all(); },
        async closeAsync() { opened.delete(sql); sql.close(); },
        async withTransactionAsync(work) {
          sql.exec("BEGIN");
          try { await work(); sql.exec("COMMIT"); }
          catch (error) { sql.exec("ROLLBACK"); throw error; }
        },
      };
    }
  `);
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "expo-sqlite") return { url: adapter, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  const archived = {
    a: { id: "a", root: "a", child: "a1", role: "system", content: "", metadata: { archived: true } },
    a1: { id: "a1", root: "a", parent: "a", role: "user", content: "archive payload", metadata: { images: ["archive-image"] } },
  };
  const active = {
    b: { id: "b", root: "b", child: "b1", role: "system", content: "", metadata: {} },
    b1: { id: "b1", root: "b", parent: "b", role: "user", content: "active payload", metadata: { images: ["active-image"] } },
  };
  const { closeFixtureConnections } = await import(adapter);
  try {
    const { saveLocalMessages, loadLocalMessages } = await import("../../utilities/local-db.ts");
    await saveLocalMessages({ ...archived, ...active });
    const before = await loadLocalMessages();
    assert.deepEqual(Object.keys(before).sort(), ["a", "a1", "b", "b1"]);
    assert.deepEqual(before.b1.metadata.images, ["active-image"]);
    await saveLocalMessages(retainArchivedMappings(before));

    closeFixtureConnections();
    const reopened = await import("../../utilities/local-db.ts?archive-reopen");
    const after = await reopened.loadLocalMessages();
    assert.deepEqual(Object.keys(after).sort(), ["a", "a1"]);
    assert.deepEqual(after.a, before.a);
    assert.deepEqual(after.a1, before.a1);
    sql = new DatabaseSync(file, { readOnly: true });
    assert.deepEqual(sql.prepare("SELECT message_id, data FROM message_images").all().map(row => [row.message_id, row.data]), [
      ["a1", "archive-image"],
    ]);
  } finally {
    sql?.close();
    closeFixtureConnections();
    hook.deregister();
    rmSync(dir, { recursive: true, force: true });
  }
});
