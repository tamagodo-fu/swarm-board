// The one rule for which ledger the environment points at. Server, `sb`, MCP, runner, guard and Slack bot all
// open it here, so they cannot end up on different ones:
//   SWARM_BOARD_DATABASE_URL (Postgres) > SWARM_BOARD_DB (SQLite path, a postgres:// URL, or ssh://<host>) > DEFAULT_DB.
//   SWARM_BOARD_PG_SCHEMA names the Postgres schema.
//   ssh://<host> is the ledger of another machine: each store call goes to `sb ledger-serve` there
//   (SWARM_BOARD_LEDGER_COMMAND, when `sb` is not on that machine's PATH for ssh).
// Beside a SQLite file, `ledgers.json` may give each org a ledger of its own (ledger-table.ts): they are used as one.
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ALL_ORGS, connectStore, joinLedgers, openPostgresStore, openSqliteStore, SwarmBoardError, type LedgerShelf, type Link, type Store } from "@swarm-board/core";
import { unassignedArchiveNeedsWordsFor } from "./agent-archive.ts";
import { sendsOnApprovalFor } from "./delivery.ts";
import { isSsh, ownLedgerPath, readLedgerTable, tablePath, tableReader, touchLedger, updateLedgerTable, type LedgerTable } from "./ledger-table.ts";

export { tablePath };
export const DEFAULT_DB = join(homedir(), ".local", "state", "swarm-board", "board.db");

export type SshLedger = { kind: "ssh"; host: string; command: string };
export type Ledger = { kind: "postgres"; url: string; schema?: string } | { kind: "sqlite"; path: string } | SshLedger;
type Env = Record<string, string | undefined>;

export function ledgerFromEnv(env: Env): Ledger {
  const url = env.SWARM_BOARD_DATABASE_URL || (/^postgres(ql)?:\/\//.test(env.SWARM_BOARD_DB ?? "") ? env.SWARM_BOARD_DB : undefined);
  if (url) return { kind: "postgres", url, ...(env.SWARM_BOARD_PG_SCHEMA ? { schema: env.SWARM_BOARD_PG_SCHEMA } : {}) };
  const ssh = /^ssh:\/\/([^/]+)\/?$/.exec(env.SWARM_BOARD_DB ?? "");
  if (ssh) return { kind: "ssh", host: ssh[1]!, command: env.SWARM_BOARD_LEDGER_COMMAND || "sb ledger-serve" };
  return { kind: "sqlite", path: env.SWARM_BOARD_DB || DEFAULT_DB };
}

/** The ledger a place in the table names. */
const ledgerAt = (env: Env, place: string): Ledger =>
  isSsh(place) ? ledgerFromEnv({ SWARM_BOARD_DB: place, SWARM_BOARD_LEDGER_COMMAND: env.SWARM_BOARD_LEDGER_COMMAND }) : { kind: "sqlite", path: place };

/** The table beside the ledger, when there is one. */
export function tableOf(env: Env): LedgerTable | null {
  const ledger = ledgerFromEnv(env);
  return ledger.kind === "sqlite" ? readLedgerTable(ledger.path) : null;
}

/** Where the ledger of one org is, or (ALL) that of the conversation over every org; null when the table does not say. */
export function ledgerOf(env: Env, org: string): Ledger | null {
  const table = tableOf(env);
  if (!table) return ledgerFromEnv(env);
  const place = org === ALL_ORGS ? table.entry : table.orgs[org];
  return place ? ledgerAt(env, place) : null;
}

/** Every ledger this environment reaches: the one SWARM_BOARD_DB names, and those of its table. */
export function ledgersOf(env: Env): Ledger[] {
  const ledger = ledgerFromEnv(env);
  if (ledger.kind !== "sqlite") return [ledger];
  const table = readLedgerTable(ledger.path);
  const places = [resolve(ledger.path), ...Object.values(table?.orgs ?? {}), ...(table?.entry ? [table.entry] : [])];
  return [...new Set(places)].map((p) => ledgerAt(env, p));
}

/** Those that are files on this machine. */
export const ledgerFiles = (env: Env): string[] => ledgersOf(env).flatMap((l) => (l.kind === "sqlite" ? [l.path] : []));

/**
 * The board: every org of the table, or of the one ledger when there is no table.
 * SWARM_BOARD_ORG is looked in first for a task id; SWARM_BOARD_ONLY_ORG opens that org alone.
 */
export async function openStoreFromEnv(env: Env): Promise<Store> {
  const ledger = ledgerFromEnv(env);
  const only = env.SWARM_BOARD_ONLY_ORG || undefined;
  // The other machine puts its own ledgers together.
  if (ledger.kind === "ssh" && !only) return openLedger(env, ledger);
  const board = joinLedgers(shelfOf(env, ledger), {
    only,
    first: env.SWARM_BOARD_ORG,
    onUnreachable: (id, err) => process.stderr.write(`swarm-board: going on without the ledger at ${id}: ${err instanceof Error ? err.message : String(err)}\n`),
  });
  if (ledger.kind === "sqlite" && readLedgerTable(ledger.path)) return board;
  const own = ledger.kind === "sqlite" ? dirname(ownLedgerPath(ledger.path, ALL_ORGS)) : "";
  if (ledger.kind === "sqlite" && !existsSync(ledger.path) && existsSync(own) && readdirSync(own).some((n) => n.endsWith(".db"))) {
    throw new SwarmBoardError("validation", `${tablePath(ledger.path)} is gone, and the orgs' ledgers are still in ${own}: put it back`);
  }
  // Without a table its one ledger is opened now: one that cannot be is told at once, not at the first call.
  await board.listOrgs();
  return board;
}

/** The one ledger of a board without a table. */
const WHOLE = "the ledger";

function shelfOf(env: Env, ledger: Ledger): LedgerShelf {
  const db = ledger.kind === "sqlite" && ledger.path !== ":memory:" ? ledger.path : null;
  const table = db === null ? () => null : tableReader(db);
  const whole = [{ id: WHOLE }];
  let last: { table: LedgerTable; ledgers: Array<{ id: string; orgs: string[]; remote: boolean }> } | null = null;
  return {
    ledgers() {
      const t = table();
      if (!t) return whole;
      if (last?.table !== t) {
        const places = [...new Set(Object.values(t.orgs))];
        last = { table: t, ledgers: places.map((id) => ({ id, orgs: Object.keys(t.orgs).filter((k) => t.orgs[k] === id), remote: isSsh(id) })) };
      }
      return last.ledgers;
    },
    async open(id) {
      if (id === WHOLE) return openLedger(env, ledger);
      const at = ledgerAt(env, id);
      // A new, empty file in its place would hide that the ledger is gone.
      if (at.kind === "sqlite" && !existsSync(at.path)) throw new SwarmBoardError("validation", `no ledger at ${at.path}, which ${tablePath(db!)} names`);
      return openLedger(env, at);
    },
    placeFor(key) {
      if (!table()) return WHOLE;
      const path = ownLedgerPath(db!, key);
      touchLedger(path);
      return path;
    },
    record(key, id) {
      if (table()) updateLedgerTable(db!, (t) => ({ ...t, orgs: { ...t.orgs, [key]: id } }));
    },
    entry() {
      const t = table();
      return t ? (t.entry ?? null) : WHOLE;
    },
  };
}

async function openLedger(env: Env, ledger: Ledger): Promise<Store> {
  if (ledger.kind === "ssh") return connectStore(() => sshLink(ledger), { where: ledger.host });
  const settings = { sendsOnApproval: sendsOnApprovalFor(env), unassignedArchiveNeedsWords: unassignedArchiveNeedsWordsFor(env) };
  if (ledger.kind === "postgres") return openPostgresStore(ledger.url, { ...settings, ...(ledger.schema ? { schema: ledger.schema } : {}) });
  // An existing file is not opened here: closing another descriptor would drop this process's SQLite locks.
  if (ledger.path !== ":memory:") touchLedger(ledger.path);
  return openSqliteStore(ledger.path, settings);
}

/** ssh that never prompts (a hook cannot answer), notices a dead link, and shares one connection between calls. */
export function sshArgs(ledger: SshLedger): string[] {
  if (!/^[\w.@-]+$/.test(ledger.host) || ledger.host.startsWith("-")) throw new SwarmBoardError("validation", `SWARM_BOARD_DB=ssh://<host>: not a host: ${ledger.host}`);
  // Only a ledger server: the variable must not make `sb` a way to run anything on that machine.
  if (!/^([\w./~=-]+ )*ledger-serve$/.test(ledger.command.trim())) {
    throw new SwarmBoardError("validation", "SWARM_BOARD_LEDGER_COMMAND must be a plain command line ending in ledger-serve");
  }
  // The socket under ~/.ssh: under the state folder its path can pass the 104 bytes macOS allows.
  const opts = ["BatchMode=yes", "ConnectTimeout=10", "ServerAliveInterval=10", "ServerAliveCountMax=2", "ControlMaster=auto", `ControlPath=${join(homedir(), ".ssh", "sb-%C")}`, "ControlPersist=10m"];
  return ["-T", ...opts.flatMap((o) => ["-o", o]), ledger.host, ledger.command];
}

function sshLink(ledger: SshLedger): Link {
  const child = spawn("ssh", sshArgs(ledger), { stdio: ["pipe", "pipe", "inherit"] });
  return {
    readable: child.stdout,
    writable: child.stdin,
    end: () => {
      child.stdin.end();
      child.kill();
    },
  };
}
