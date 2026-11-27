#!/usr/bin/env node
// swarm-board server. Env: SWARM_BOARD_PORT (default 4517), SWARM_BOARD_WEB (built web dir), and the ledger
// (SWARM_BOARD_DATABASE_URL / SWARM_BOARD_DB / SWARM_BOARD_PG_SCHEMA, the same rule as `sb`: packages/cli/src/open.ts).
// SWARM_BOARD_STATE_DIR (default ~/.local/state/swarm-board): its artifacts/ folder holds the files agents attached,
// its queue/ folder the runner's start line.
// `herdr` on PATH: your messages to a task and 止める reach the agent's pane through it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ledgerFromEnv, openStoreFromEnv } from "@swarm-board/cli/open";
import { startServer } from "./serve.ts";

const env = process.env;
const port = Number(env.SWARM_BOARD_PORT ?? 4517);
const defaultWeb = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const web = resolve(env.SWARM_BOARD_WEB ?? defaultWeb);
const stateDir = env.SWARM_BOARD_STATE_DIR || join(homedir(), ".local/state/swarm-board");
const artifactsDir = join(stateDir, "artifacts");

const store = await openStoreFromEnv(env);
const server = await startServer({ store, port, staticDir: existsSync(web) ? web : undefined, artifactsDir, stateDir, env });
// The Postgres URL carries a password: it is named, never printed.
const ledger = ledgerFromEnv(env);
console.log(`swarm-board: ${server.url} (db: ${ledger.kind === "postgres" ? "postgres" : ledger.path})`);

const stop = async () => {
  await server.close();
  await store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
