// A ledger made when 後回し was "until a time": what is still put off stays at the end after the upgrade.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore, type Store } from "../src/index.ts";
import { DEFAULT_MIGRATIONS_DIR } from "../src/db/migrate.ts";

const dirs: string[] = [];
let store: Store | undefined;
afterEach(async () => {
  await store?.close();
  store = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("migration 005", () => {
  it("carries over a later you have not acted on since, and not one you have", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-mig-"));
    dirs.push(dir);
    const old = join(dir, "migrations");
    mkdirSync(old);
    for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR).filter((f) => f < "005")) copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(old, f));
    const path = join(dir, "board.db");
    const s = await openSqliteStore(path, { migrationsDir: old });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await s.close();

    const db = new Database(path);
    const task = db.prepare(
      `INSERT INTO tasks (id, org_id, identifier, number, title, description, state_name, state_type, labels, attachments, premises, snoozed_until_at, created_at, updated_at, state_changed_at)
       VALUES (?, ?, ?, ?, 't', '', 'Triage', 'triage', '[]', '[]', '[]', '2026-11-02T03:00:00.000Z', '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z')`,
    );
    task.run("t1", org.id, "EX-1", 1);
    task.run("t2", org.id, "EX-2", 2);
    task.run("t3", org.id, "EX-3", 3);
    const event = db.prepare(
      `INSERT INTO events (id, org_id, task_id, seq, type, actor_kind, actor_name, body, data, undoable, created_at)
       VALUES (?, ?, ?, ?, ?, 'human', 'you', '', '{}', 0, ?)`,
    );
    event.run("e1", org.id, "t1", 1, "snoozed", "2026-11-02T00:00:00.000Z");
    event.run("e2", org.id, "t1", 2, "comment", "2026-11-02T00:00:00.000Z"); // the one written with the later
    event.run("e3", org.id, "t2", 3, "snoozed", "2026-11-02T00:00:00.000Z");
    event.run("e4", org.id, "t2", 4, "state_changed", "2026-11-03T00:00:00.000Z");
    event.run("e5", org.id, "t3", 5, "snoozed", "2026-11-02T00:00:00.000Z");
    event.run("e6", org.id, "t3", 6, "comment", "2026-11-02T01:00:00.000Z"); // written an hour later: acted on
    // that later was recorded for undo, with a row that has no put_off_at
    const before = db.prepare("SELECT * FROM tasks WHERE id = 't1'").get() as Record<string, unknown>;
    db.prepare("UPDATE events SET undoable = 1, data = ? WHERE id = 'e1'").run(
      JSON.stringify({ undo: { created: [], before: [["tasks", { ...before, snoozed_until_at: null }]], taskVersion: before.version } }),
    );
    db.prepare("UPDATE orgs SET task_seq = 3, event_seq = 6").run();
    db.close();

    store = await openSqliteStore(path);
    expect((await store.getTask("t1"))!.putOffAt).toBe("2026-11-02T00:00:00.000Z");
    expect((await store.getTask("t2"))!.putOffAt).toBeNull();
    expect((await store.getTask("t3"))!.putOffAt).toBeNull();

    await store.undo((await store.getOrg("EX"))!.id);
    expect((await store.getTask("t1"))!.putOffAt).toBeNull();
  });
});
