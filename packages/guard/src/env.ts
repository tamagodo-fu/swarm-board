// The same ledger rule as `sb` and the server. Only that module of the CLI is loaded (the hook runs on every tool call).
import { resolve } from "node:path";
import { ledgerFromEnv } from "@swarm-board/cli/open";
import type { BoardAddress } from "./self-approval.ts";

export { openStoreFromEnv } from "@swarm-board/cli/open";

export function boardAddress(env: Record<string, string | undefined>): BoardAddress {
  const ledger = ledgerFromEnv(env);
  const port = Number(env.SWARM_BOARD_PORT || 4517);
  return ledger.kind === "sqlite" ? { dbPath: resolve(ledger.path), dbUrl: null, port } : { dbPath: null, dbUrl: ledger.url, port };
}
