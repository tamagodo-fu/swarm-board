// `sb ledger-serve`: run on the ledger's machine (over ssh) for `sb`, the guard, MCP and the runner of another
// machine whose SWARM_BOARD_DB is ssh://<this host>. It answers store calls on stdin and stdout until stdin ends.
import { existsSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { serveStore, SwarmBoardError } from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";
import { tablePath } from "./ledger-table.ts";
import { ledgerFromEnv, openStoreFromEnv } from "./open.ts";
import { notingComments } from "./remote-comments.ts";
import { markResident } from "./resident.ts";

export async function ledgerServe(env: Record<string, string | undefined>, input: Readable, output: Writable): Promise<void> {
  // The calls it answers include the person's own (approving, moving): an agent must not get them this way.
  if (env.SWARM_BOARD_AGENT) throw new SwarmBoardError("validation", "sb ledger-serve is the person's; it is refused where an agent runs (SWARM_BOARD_AGENT is set)");
  const ledger = ledgerFromEnv(env);
  if (ledger.kind === "ssh") throw new SwarmBoardError("validation", `this machine's ledger is on another machine (${ledger.host}): serve it from there`);
  // A wrong path (another environment than the server's) must fail, not hand out a new, empty board.
  // (With a table of ledgers each org's own file is checked as it is opened.)
  if (ledger.kind === "sqlite" && !existsSync(ledger.path) && !existsSync(tablePath(ledger.path))) throw new SwarmBoardError("validation", `no ledger at ${ledger.path}: set SWARM_BOARD_DB as the server has it`);
  const store = await openStoreFromEnv(env);
  // Restoring a backup refuses while another machine is using the ledger.
  const stateDir = defaultStateDir(env);
  const unmark = markResident(stateDir, "ledger");
  try {
    await serveStore(notingComments(store, stateDir), input, output);
  } finally {
    unmark();
    await store.close();
  }
}
