// The one rule for which ledger the environment points at. Server, `sb`, MCP, runner, guard and Slack bot all
// open it here, so they cannot end up on different ones:
//   SWARM_BOARD_DATABASE_URL (Postgres) > SWARM_BOARD_DB (SQLite path, or a postgres:// URL) > DEFAULT_DB.
//   SWARM_BOARD_PG_SCHEMA names the Postgres schema.
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { openPostgresStore, openSqliteStore, type Store } from "@swarm-board/core";
import { sendsOnApprovalFor } from "./delivery.ts";

export const DEFAULT_DB = join(homedir(), ".local", "state", "swarm-board", "board.db");

export type Ledger = { kind: "postgres"; url: string; schema?: string } | { kind: "sqlite"; path: string };

export function ledgerFromEnv(env: Record<string, string | undefined>): Ledger {
  const url = env.SWARM_BOARD_DATABASE_URL || (/^postgres(ql)?:\/\//.test(env.SWARM_BOARD_DB ?? "") ? env.SWARM_BOARD_DB : undefined);
  if (url) return { kind: "postgres", url, ...(env.SWARM_BOARD_PG_SCHEMA ? { schema: env.SWARM_BOARD_PG_SCHEMA } : {}) };
  return { kind: "sqlite", path: env.SWARM_BOARD_DB || DEFAULT_DB };
}

export async function openStoreFromEnv(env: Record<string, string | undefined>): Promise<Store> {
  const ledger = ledgerFromEnv(env);
  const sendsOnApproval = sendsOnApprovalFor(env);
  if (ledger.kind === "postgres") return openPostgresStore(ledger.url, { sendsOnApproval, ...(ledger.schema ? { schema: ledger.schema } : {}) });
  if (ledger.path !== ":memory:") {
    mkdirSync(dirname(ledger.path), { recursive: true });
    // A new ledger is the owner's only (SQLite gives its -wal and -shm files the same mode). An existing one is
    // left as it is, and not opened here: closing another descriptor would drop this process's SQLite locks.
    if (!existsSync(ledger.path)) closeSync(openSync(ledger.path, "a", 0o600));
  }
  return openSqliteStore(ledger.path, { sendsOnApproval });
}
