import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_MIGRATIONS_DIR } from "../src/db/migrate.ts";
import { openSqliteDb } from "../src/db/sqlite.ts";
import { openSqliteStore, type Store } from "../src/index.ts";

let dir: string;
let store: Store | undefined;
afterEach(async () => {
  await store?.close();
  rmSync(dir, { recursive: true, force: true });
});

it("indexes existing conversation lines when a ledger upgrades", async () => {
  dir = mkdtempSync(join(tmpdir(), "sb-migrate-conversation-"));
  const old = join(dir, "migrations");
  mkdirSync(old);
  for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR).filter((f) => f < "006")) copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(old, f));
  const path = join(dir, "board.db");
  store = await openSqliteStore(path, { migrationsDir: old });
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const question = await store.addOrgMessage(org.id, { author: "you", body: "how is the task?" });
  const task = await store.createTask(org.id, { title: "example task" });
  const reply = await store.addOrgMessage(org.id, { author: "chief-of-staff", body: "still waiting" });
  await store.comment(task.id, "later update");
  await store.close();
  store = undefined;

  store = await openSqliteStore(path);
  const db = openSqliteDb(path);
  try {
    // Force the index so this checks the upgraded ledger without relying on SQLite's plan for a tiny fixture.
    expect(await db.all("SELECT id FROM events INDEXED BY events_org_message_seq WHERE org_id = ? AND type = 'org_message' ORDER BY seq DESC", [org.id]))
      .toEqual([{ id: reply.id }, { id: question.id }]);
  } finally {
    await db.close();
  }
});
