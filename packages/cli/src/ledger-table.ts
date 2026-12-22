// The table that says which ledger each org is in: `ledgers.json`, beside the file SWARM_BOARD_DB names.
//   { "orgs": { "EX": "ledgers/ex.db", "FX": "ssh://board-host" }, "entry": "ledgers/all.db" }
// A path is taken from the table's folder. "entry" is where the conversation over all orgs is kept; a machine that
// holds one org for somebody else's board has none. Without a table, every org is in the SWARM_BOARD_DB file.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ALL_ORGS, SwarmBoardError } from "@swarm-board/core";

export interface LedgerTable {
  /** Org key → an absolute path, or ssh://<host>. */
  orgs: Record<string, string>;
  entry?: string;
}

export const tablePath = (db: string) => join(dirname(resolve(db)), "ledgers.json");
export const isSsh = (place: string) => place.startsWith("ssh://");

/** The table beside the ledger file `db`, or null when there is none. One that cannot be read stops the caller: going
 * on with the old file would write where nobody looks. */
export function readLedgerTable(db: string): LedgerTable | null {
  const path = tablePath(db);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const refuse = (why: string): never => {
    throw new SwarmBoardError("validation", `${path}: ${why}`);
  };
  let raw: { orgs?: unknown; entry?: unknown };
  try {
    raw = JSON.parse(text) as typeof raw;
  } catch {
    return refuse("not JSON");
  }
  const place = (v: unknown, of: string): string => {
    if (typeof v !== "string" || !v || (/^\w+:\/\//.test(v) && !isSsh(v))) return refuse(`${of} must be a file or ssh://<host>`);
    return isSsh(v) ? v : resolve(dirname(path), v);
  };
  const orgs = raw?.orgs;
  if (!orgs || typeof orgs !== "object" || Array.isArray(orgs)) return refuse('"orgs" must say which ledger each org is in');
  for (const key of Object.keys(orgs)) if (!/^[A-Z][A-Z0-9]{0,9}$/.test(key) || key === ALL_ORGS) refuse(`"${key}" is not an org key`);
  return {
    orgs: Object.fromEntries(Object.entries(orgs).map(([key, v]) => [key, place(v, key)])),
    ...(raw.entry === undefined ? {} : { entry: place(raw.entry, "entry") }),
  };
}

export function writeLedgerTable(db: string, table: LedgerTable): void {
  const path = tablePath(db);
  /** As the person would write it: a file in the table's folder by its path from there. */
  const short = (place: string) => {
    const from = isSsh(place) ? place : relative(dirname(path), place);
    return isSsh(place) || from.startsWith("..") || isAbsolute(from) ? place : from;
  };
  const out = { orgs: Object.fromEntries(Object.entries(table.orgs).map(([k, v]) => [k, short(v)])), ...(table.entry ? { entry: short(table.entry) } : {}) };
  // Readers never see a half-written table.
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  renameSync(partial, path);
}

const LOCK_WAIT_MS = 5000;

/** Changes the table as it is now: a change another process makes at the same time is kept. */
export function updateLedgerTable(db: string, change: (table: LedgerTable) => LedgerTable): void {
  const lock = `${tablePath(db)}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Date.now() > until) throw new SwarmBoardError("validation", `${lock} is there: another program is changing the table. If none is, delete it and try again`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // the change itself takes a moment
    }
  }
  try {
    writeLedgerTable(db, change(readLedgerTable(db) ?? { orgs: {} }));
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Where a new org's own ledger goes. */
export const ownLedgerPath = (db: string, key: string) => join(dirname(tablePath(db)), "ledgers", `${key.toLowerCase()}.db`);

/** An empty ledger file, which only its owner reads (SQLite gives its -wal and -shm files the same mode). */
export function touchLedger(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
}

/** Reads the table again only when the file changed: the same object means the same table. */
export function tableReader(db: string): () => LedgerTable | null {
  let stamp: string | undefined;
  let table: LedgerTable | null = null;
  return () => {
    const s = statSync(tablePath(db), { throwIfNoEntry: false });
    const now = s ? `${s.ino}:${s.mtimeMs}:${s.size}` : "";
    if (now !== stamp) {
      table = readLedgerTable(db);
      stamp = now;
    }
    return table;
  };
}
