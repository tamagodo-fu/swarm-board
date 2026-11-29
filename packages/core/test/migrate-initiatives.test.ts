// A ledger made before Initiatives (goals table, tasks.goal_key) opens with its links intact.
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

/** A ledger at migration 003 with goals, a task linked to one, a task linked to a goal long gone, and an undoable edit. */
async function oldLedger(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "sb-mig-"));
  dirs.push(dir);
  const old = join(dir, "migrations");
  mkdirSync(old);
  for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR).filter((f) => f < "004")) copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(old, f));
  const path = join(dir, "board.db");
  const s = await openSqliteStore(path, { migrationsDir: old });
  const org = await s.createOrg({ key: "EX", name: "Example" });
  await s.close();

  const db = new Database(path);
  const goal = db.prepare(
    "INSERT INTO goals (org_id, key, type, kind, parent_key, objective_key, statement, milestone, source, version, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'src', '1', '2026-11-01T00:00:00.000Z')",
  );
  goal.run(org.id, "team/O1", "Objective", null, null, null, "Be fast", null);
  goal.run(org.id, "team/KR1-1", "Key Result", "committed", null, "team/O1", "Under a day", "half");
  const task = db.prepare(
    `INSERT INTO tasks (id, org_id, identifier, number, title, description, state_name, state_type, labels, attachments, premises, goal_key, created_at, updated_at, state_changed_at)
     VALUES (?, ?, ?, ?, ?, '', 'Triage', 'triage', '[]', '[]', '[]', ?, '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z')`,
  );
  task.run("t1", org.id, "EX-1", 1, "linked", "team/KR1-1");
  task.run("t2", org.id, "EX-2", 2, "orphan", "team/KR9");
  task.run("t3", org.id, "EX-3", 3, "chore", null);
  // an archive recorded before the migration: its undo data holds the old column name
  const before = db.prepare("SELECT * FROM tasks WHERE id = 't3'").get() as Record<string, unknown>;
  db.prepare("UPDATE tasks SET state_name = 'Canceled', state_type = 'canceled', version = 2 WHERE id = 't3'").run();
  db.prepare("UPDATE orgs SET task_seq = 3, event_seq = 1").run();
  db.prepare(
    `INSERT INTO events (id, org_id, task_id, seq, type, actor_kind, actor_name, body, data, undoable, created_at)
     VALUES ('e1', ?, 't3', 1, 'archived', 'human', 'you', '', ?, 1, '2026-11-02T00:00:00.000Z')`,
  ).run(org.id, JSON.stringify({ undo: { created: [], before: [["tasks", before]], taskVersion: 2 } }));
  db.close();
  return path;
}

describe("migration 004: goals become imported initiatives", () => {
  it("keeps every task link, turns goals into imported initiatives, and marks links to goals long gone", async () => {
    store = await openSqliteStore(await oldLedger());
    const org = (await store.getOrg("EX"))!;
    const all = await store.listInitiatives(org.id);
    expect(all.map((i) => [i.key, i.name, i.parentKey, i.imported, i.status, i.missingSince !== null])).toEqual([
      ["team/KR1-1", "Under a day", "team/O1", true, null, false],
      ["team/KR9", "team/KR9", null, true, null, true],
      ["team/O1", "Be fast", null, true, null, false],
    ]);
    expect(all[0]!.description).toContain("half");
    expect((await store.listTasks(org.id, { includeCanceled: true })).map((t) => t.initiative)).toEqual(["team/KR1-1", "team/KR9", null]);
  });

  it("can still undo an action recorded before it", async () => {
    store = await openSqliteStore(await oldLedger());
    const org = (await store.getOrg("EX"))!;
    const r = await store.undo(org.id);
    expect(r.task!.state.name).toBe("Triage");
  });
});
