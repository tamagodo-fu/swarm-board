// A backup is one folder: the SQLite ledger (or each org's own, and the table that names them) and the files it points
// to. The ledger names those files, so the two are only useful together.
import { cpSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { backupSqlite, fileStamp, sqliteInUse, sqliteIntegrity, SwarmBoardError } from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";
import { isSsh, ownLedgerPath, readLedgerTable, tablePath, writeLedgerTable, type LedgerTable } from "./ledger-table.ts";
import { DEFAULT_DB, ledgerFiles, ledgerFromEnv } from "./open.ts";
import { liveResidents } from "./resident.ts";
import { chatFilesDir } from "./task-files.ts";

type Env = Record<string, string | undefined>;

const MANIFEST = "backup.json";
const LEDGER = "board.db";

const refuse = (why: string) => new SwarmBoardError("validation", why);

/** The folders of files, by their name in a backup and where the state folder keeps them. */
const fileFolders = (stateDir: string) => [
  { name: "artifacts", path: join(stateDir, "artifacts") },
  { name: "files", path: join(stateDir, "files") },
  { name: "chat-files", path: chatFilesDir(stateDir) },
];

function sqlitePath(env: Env): string {
  const ledger = ledgerFromEnv(env);
  if (ledger.kind === "postgres") {
    throw refuse("the ledger is Postgres: back it up with pg_dump, and copy the state folder's artifacts/ and files/ (see README)");
  }
  if (ledger.kind === "ssh") throw refuse(`the ledger is on ${ledger.host}: back it up and restore it there`);
  return resolve(ledger.path);
}

const stateDirOf = (env: Env) => resolve(defaultStateDir(env));

/** The ledgers of the table on this machine → where they go beside the table of the backup, whose board file is `copy`. */
function copiesOf(table: LedgerTable, copy: string): Map<string, string> {
  const named: Array<[string, string]> = [...Object.entries(table.orgs), ...(table.entry ? [["all", table.entry] as [string, string]] : [])];
  // Orgs that share a file: it goes by the first one's name.
  return new Map(named.filter(([, place]) => !isSsh(place)).reverse().map(([key, place]) => [place, ownLedgerPath(copy, key)]));
}

/** Makes <outDir>/swarm-board-backup-<time>/ and returns it. Safe while the board is running. */
export async function createBackup(env: Env, outDir: string | undefined, now = new Date()): Promise<string> {
  const ledger = sqlitePath(env);
  const table = readLedgerTable(ledger);
  for (const file of table ? copiesOf(table, ledger).keys() : [ledger]) if (!existsSync(file)) throw refuse(`no ledger at ${file} (set SWARM_BOARD_DB)`);
  const stateDir = stateDirOf(env);
  const out = resolve(outDir ?? join(stateDir, "backups"));
  const dest = join(out, `swarm-board-backup-${fileStamp(now)}`);
  const partial = `${dest}.partial`;
  mkdirSync(out, { recursive: true });
  mkdirSync(partial, { mode: 0o700 });
  try {
    // The ledger first: a file is written before the ledger names it, so every file the copy names is there.
    if (table) {
      const copies = copiesOf(table, join(partial, LEDGER));
      mkdirSync(join(partial, "ledgers"));
      for (const [file, to] of copies) await backupSqlite(file, to);
      const orgs = Object.fromEntries(Object.entries(table.orgs).map(([key, place]) => [key, copies.get(place) ?? place]));
      writeLedgerTable(join(partial, LEDGER), { orgs, ...(table.entry ? { entry: copies.get(table.entry) ?? table.entry } : {}) });
    } else await backupSqlite(ledger, join(partial, LEDGER));
    for (const f of fileFolders(stateDir)) {
      if (existsSync(f.path)) cpSync(f.path, join(partial, f.name), { recursive: true });
    }
    writeFileSync(join(partial, MANIFEST), JSON.stringify({ format: 1, createdAt: now.toISOString() }) + "\n");
    renameSync(partial, dest);
  } catch (e) {
    rmSync(partial, { recursive: true, force: true });
    throw e;
  }
  return dest;
}

/** Moving only one of the two would restore the other over the everyday one. */
function refuseHalfMoved(env: Env): void {
  const { SWARM_BOARD_DB: db, SWARM_BOARD_STATE_DIR: state } = env;
  const half = (db && !state && resolve(db) !== DEFAULT_DB) || (state && !db && resolve(state) !== resolve(defaultStateDir({})));
  if (half) throw refuse("only one of SWARM_BOARD_DB and SWARM_BOARD_STATE_DIR points somewhere else: set both, so you know what is replaced");
}

export interface Restored {
  ledger: string;
  stateDir: string;
  /** What was there before, renamed beside it. */
  kept: string[];
}

/** Puts a backup in place of the ledger and files the environment names. Nothing may be using them. */
export function restoreBackup(env: Env, from: string, now = new Date()): Restored {
  const source = resolve(from);
  const copy = join(source, LEDGER);
  const table = readLedgerTable(copy);
  if (!existsSync(join(source, MANIFEST)) || (!table && !existsSync(copy))) throw refuse(`${source} is not a backup made by sb backup`);
  const copies = table ? [...copiesOf(table, copy).keys()] : [copy];
  for (const file of copies) {
    const linked = existsSync(file) && realpathSync(file) !== join(realpathSync(source), relative(source, file));
    if (linked || (table && resolve(file, "..") !== join(source, "ledgers"))) throw refuse(`${source} names a ledger outside it: ${file}`);
    const verdict = existsSync(file) ? sqliteIntegrity(file) : "it is not there";
    if (verdict !== "ok") throw refuse(`the ledger in ${source} is damaged (${relative(source, file)}): ${verdict}`);
  }

  const ledger = sqlitePath(env);
  refuseHalfMoved(env);
  const stateDir = stateDirOf(env);
  const running = liveResidents(stateDir);
  if (running.length) throw refuse(`stop these first, then restore: ${running.join(", ")}. If one is not running, delete its mark file`);
  const inPlace = ledgerFiles(env);
  const inUse = inPlace.filter((file) => existsSync(file) && sqliteInUse(file));
  if (inUse.length) throw refuse(`${inUse.join(", ")} is open: stop the server, the runner, the Slack bot and any agent using it, then restore`);

  const restored = new Map(copies.map((file) => [resolve(ledger, "..", relative(source, file) === LEDGER ? ledger : relative(source, file)), file]));
  const aside = (path: string) => `${path}.before-restore-${fileStamp(now)}`;
  const targets = [
    // Every ledger in use goes aside, also one the backup has nothing for.
    // -wal and -shm belong to the ledger being replaced: left behind, they would be replayed into the restored one.
    ...[...new Set([...inPlace, ...restored.keys()])].flatMap((file) =>
      ["", "-wal", "-shm"].map((s) => ({ from: s ? null : (restored.get(file) ?? null), to: file + s, aside: `${aside(file)}${s}` })),
    ),
    { from: table ? tablePath(copy) : null, to: tablePath(ledger), aside: aside(tablePath(ledger)) },
    ...fileFolders(stateDir).map((f) => ({ from: join(source, f.name), to: f.path, aside: `${f.path}.before-restore-${fileStamp(now)}` })),
  ];

  mkdirSync(stateDir, { recursive: true });
  for (const file of restored.keys()) mkdirSync(resolve(file, ".."), { recursive: true });
  // Copy everything in beside the targets first: a full disk then leaves the board as it was.
  const staged = targets.flatMap((t) => (t.from && existsSync(t.from) ? [{ from: t.from, at: `${t.to}.restoring`, to: t.to }] : []));
  const replaced: string[] = [];
  const moved: Array<[string, string]> = [];
  const move = (a: string, b: string) => {
    renameSync(a, b);
    moved.push([a, b]);
  };
  const clearStaged = () => staged.forEach((s) => rmSync(s.at, { recursive: true, force: true }));
  try {
    clearStaged(); // what an interrupted restore left
    for (const s of staged) cpSync(s.from, s.at, { recursive: true });
    for (const t of targets) {
      if (!existsSync(t.to)) continue;
      move(t.to, t.aside);
      replaced.push(t.aside);
    }
    for (const s of staged) move(s.at, s.to);
  } catch (e) {
    for (const [a, b] of moved.reverse()) renameSync(b, a);
    clearStaged();
    throw e;
  }
  return { ledger, stateDir, kept: replaced.filter((p) => !/-(wal|shm)$/.test(p)) };
}
