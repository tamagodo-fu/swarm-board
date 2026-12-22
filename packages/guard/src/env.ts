// The same ledger rule as `sb` and the server. Only that module of the CLI is loaded (the hook runs on every tool call).
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ledgersOf, tablePath } from "@swarm-board/cli/open";
import type { Installed } from "./config-write.ts";
import type { BoardAddress } from "./self-approval.ts";

export { openStoreFromEnv } from "@swarm-board/cli/open";

export function boardAddress(env: Record<string, string | undefined>): BoardAddress {
  const port = Number(env.SWARM_BOARD_PORT || 4517);
  const all = ledgersOf(env);
  const [first, ...files] = all.flatMap((l) => (l.kind === "sqlite" ? [l.path] : []));
  const ssh = all.flatMap((l) => (l.kind === "ssh" ? [{ host: l.host, command: l.command, names: realNames(l.host) }] : []));
  const url = all.flatMap((l) => (l.kind === "postgres" ? [l.url] : []))[0];
  return { dbPath: first ?? null, ledgers: first ? [tablePath(first), ...files] : [], dbUrl: url ?? null, port, ssh };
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
