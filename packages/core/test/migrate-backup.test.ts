// A SQLite ledger is copied aside before an upgrade changes it.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore, sqliteIntegrity } from "../src/index.ts";
import { DEFAULT_MIGRATIONS_DIR } from "../src/db/migrate.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function ledger() {
  const dir = mkdtempSync(join(tmpdir(), "sb-premig-"));
  dirs.push(dir);
  const migrations = join(dir, "migrations");
  mkdirSync(migrations);
  for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR)) copyFileSync(join(DEFAULT_MIGRATIONS_DIR, f), join(migrations, f));
  const path = join(dir, "board.db");
  const open = async () => (await openSqliteStore(path, { migrationsDir: migrations })).close();
  const copies = () => readdirSync(dir).filter((n) => n.startsWith("board.db.bak-before-") && !/-(wal|shm)$/.test(n));
  return { dir, migrations, path, open, copies };
}

describe("before a migration", () => {
  it("copies the ledger as it was, once, and not for a new or up-to-date one", async () => {
    const l = await ledger();
    await l.open(); // new: nothing to keep
    await l.open(); // up to date
    expect(l.copies()).toEqual([]);

    writeFileSync(join(l.migrations, "900_extra.sql"), "CREATE TABLE extra (id TEXT);");
    await l.open();
    await l.open();
    expect(l.copies()).toEqual([expect.stringMatching(/^board\.db\.bak-before-900-/)]);
    const copy = join(l.dir, l.copies()[0]!);
    expect(sqliteIntegrity(copy)).toBe("ok");
    const db = new Database(copy, { readonly: true });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'extra'").get()).toBeUndefined();
    db.close();
  });

  it("does not migrate when the copy cannot be made", async () => {
    const l = await ledger();
    await l.open();
    writeFileSync(join(l.migrations, "900_extra.sql"), "CREATE TABLE extra (id TEXT);");
    // a folder where the copy would go
    const now = "2026-01-01T00:00:00.000Z";
    mkdirSync(join(l.dir, "board.db.bak-before-900-20260101-000000-000.tmp", "x"), { recursive: true });
    await expect(openSqliteStore(l.path, { migrationsDir: l.migrations, now: () => new Date(now) })).rejects.toThrow();
    const db = new Database(l.path, { readonly: true });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'extra'").get()).toBeUndefined();
    db.close();
  });
});
