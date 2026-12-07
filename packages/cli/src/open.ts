// The one rule for which ledger the environment points at. Server, `sb`, MCP, runner, guard and Slack bot all
// open it here, so they cannot end up on different ones:
//   SWARM_BOARD_DATABASE_URL (Postgres) > SWARM_BOARD_DB (SQLite path, a postgres:// URL, or ssh://<host>) > DEFAULT_DB.
//   SWARM_BOARD_PG_SCHEMA names the Postgres schema.
//   ssh://<host> is the ledger of another machine: each store call goes to `sb ledger-serve` there
//   (SWARM_BOARD_LEDGER_COMMAND, when `sb` is not on that machine's PATH for ssh).
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { connectStore, openPostgresStore, openSqliteStore, SwarmBoardError, type Link, type Store } from "@swarm-board/core";
import { sendsOnApprovalFor } from "./delivery.ts";

export const DEFAULT_DB = join(homedir(), ".local", "state", "swarm-board", "board.db");

export type SshLedger = { kind: "ssh"; host: string; command: string };
export type Ledger = { kind: "postgres"; url: string; schema?: string } | { kind: "sqlite"; path: string } | SshLedger;

export function ledgerFromEnv(env: Record<string, string | undefined>): Ledger {
  const url = env.SWARM_BOARD_DATABASE_URL || (/^postgres(ql)?:\/\//.test(env.SWARM_BOARD_DB ?? "") ? env.SWARM_BOARD_DB : undefined);
  if (url) return { kind: "postgres", url, ...(env.SWARM_BOARD_PG_SCHEMA ? { schema: env.SWARM_BOARD_PG_SCHEMA } : {}) };
  const ssh = /^ssh:\/\/([^/]+)\/?$/.exec(env.SWARM_BOARD_DB ?? "");
  if (ssh) return { kind: "ssh", host: ssh[1]!, command: env.SWARM_BOARD_LEDGER_COMMAND || "sb ledger-serve" };
  return { kind: "sqlite", path: env.SWARM_BOARD_DB || DEFAULT_DB };
}

export async function openStoreFromEnv(env: Record<string, string | undefined>): Promise<Store> {
  const ledger = ledgerFromEnv(env);
  if (ledger.kind === "ssh") return connectStore(() => sshLink(ledger), { where: ledger.host });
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
