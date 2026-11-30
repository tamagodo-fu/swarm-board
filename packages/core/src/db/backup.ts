// Copying a SQLite ledger safely. It runs in WAL mode, so copying the file while it is in use can lose or mix writes:
// copies are made with SQLite's online backup.
import { chmodSync, renameSync, rmSync } from "node:fs";
import Database from "better-sqlite3";

/** For file names: 20261130-061500-123 (UTC). */
export const fileStamp = (d: Date): string => d.toISOString().replace(/[-:Z]/g, "").replace(/[T.]/g, "-");

/** One consistent copy of the ledger at `from`, as a single file at `to` only its owner reads. Writers carry on. */
export async function backupSqlite(from: string, to: string): Promise<void> {
  const tmp = `${to}.tmp`;
  const source = new Database(from, { fileMustExist: true });
  try {
    // All pages in one step: a copy made in several would start over each time another process writes.
    await source.backup(tmp, { progress: () => 0x7fffffff });
  } finally {
    source.close();
  }
  chmodSync(tmp, 0o600);
  const copy = new Database(tmp);
  try {
    copy.pragma("journal_mode = DELETE"); // no -wal / -shm files beside the copy
  } finally {
    copy.close();
  }
  const verdict = sqliteIntegrity(tmp);
  if (verdict !== "ok") {
    rmSync(tmp, { force: true });
    throw new Error(`the copy of ${from} failed its integrity check: ${verdict}`);
  }
  renameSync(tmp, to);
}

const isBroken = (e: unknown) => /^SQLITE_(NOTADB|CORRUPT)/.test((e as { code?: string }).code ?? "");

/** "ok", or what is wrong with the file. */
export function sqliteIntegrity(path: string): string {
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    return (db.pragma("integrity_check") as Array<{ integrity_check: string }>).map((r) => r.integrity_check).join("; ");
  } catch (e) {
    if (isBroken(e)) return (e as Error).message;
    throw e;
  } finally {
    db?.close();
  }
}

/** Whether any connection, in this process or another, holds the ledger. A file too broken to open is held by none. */
export function sqliteInUse(path: string): boolean {
  const db = new Database(path, { fileMustExist: true, timeout: 0 });
  try {
    // In WAL mode every open connection keeps a shared lock, which an exclusive one cannot be taken over.
    db.pragma("locking_mode = EXCLUSIVE");
    db.exec("BEGIN IMMEDIATE; ROLLBACK");
    return false;
  } catch (e) {
    if ((e as { code?: string }).code?.startsWith("SQLITE_BUSY")) return true;
    if (isBroken(e)) return false;
    throw e;
  } finally {
    db.close();
  }
}

/** Keeps the ledger as it is before the migration `next` changes it: <path>.bak-before-005-<time>. */
export async function backupBeforeMigration(path: string, next: string, now: Date): Promise<void> {
  const to = `${path}.bak-before-${next.split("_")[0]}-${fileStamp(now)}`;
  await backupSqlite(path, to);
  // The server and the runner start together: if the other one migrated first, this copy is not "before".
  const copy = new Database(to, { readonly: true });
  const late = copy.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(next);
  copy.close();
  if (late) rmSync(to);
}
