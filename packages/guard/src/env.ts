// The same ledger rule as `sb` and the server. Only that module of the CLI is loaded (the hook runs on every tool call).
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ledgerFromEnv } from "@swarm-board/cli/open";
import type { Installed } from "./config-write.ts";
import type { BoardAddress } from "./self-approval.ts";

export { openStoreFromEnv } from "@swarm-board/cli/open";

export function boardAddress(env: Record<string, string | undefined>): BoardAddress {
  const ledger = ledgerFromEnv(env);
  const port = Number(env.SWARM_BOARD_PORT || 4517);
  if (ledger.kind === "sqlite") return { dbPath: resolve(ledger.path), dbUrl: null, port };
  if (ledger.kind === "ssh") return { dbPath: null, dbUrl: null, port, ssh: { host: ledger.host, command: ledger.command, names: realNames(ledger.host) } };
  return { dbPath: null, dbUrl: ledger.url, port };
}

/** The installed files the guard keeps an agent from rewriting. */
export function installedFiles(env: Record<string, string | undefined>): Installed {
  const root = fileURLToPath(new URL("../../..", import.meta.url)).replace(/\/$/, "");
  const orgsDirs = [join(root, "orgs"), ...(env.SWARM_BOARD_ORGS_DIR ? [resolve(env.SWARM_BOARD_ORGS_DIR)] : [])];
  return { root, orgsDirs, stateDir: resolve(env.SWARM_BOARD_STATE_DIR || join(homedir(), ".local/state/swarm-board")) };
}

/** The name an ssh alias stands for (`ssh -G`), so that the host is known by it too. None when ssh cannot say. */
function realNames(host: string): string[] {
  try {
    const out = execFileSync("ssh", ["-G", host], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").flatMap((l) => (l.startsWith("hostname ") ? [l.slice(9).trim()] : []));
  } catch {
    return [];
  }
}
