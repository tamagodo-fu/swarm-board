#!/usr/bin/env node
// swarm-board server. Env: SWARM_BOARD_PORT (default 4517), SWARM_BOARD_DB (SQLite path or postgres:// URL,
// default ./swarm-board.db), SWARM_BOARD_PG_SCHEMA (Postgres only), SWARM_BOARD_WEB (built web dir).
// SWARM_BOARD_STATE_DIR (default ~/.local/state/swarm-board): its artifacts/ folder holds the files agents attached,
// its queue/ folder the runner's start line.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openPostgresStore, openSqliteStore } from "@swarm-board/core";
import { startServer } from "./serve.ts";

const env = process.env;
const port = Number(env.SWARM_BOARD_PORT ?? 4517);
const db = env.SWARM_BOARD_DB ?? "swarm-board.db";
const defaultWeb = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const web = resolve(env.SWARM_BOARD_WEB ?? defaultWeb);
const stateDir = env.SWARM_BOARD_STATE_DIR || join(homedir(), ".local/state/swarm-board");
const artifactsDir = join(stateDir, "artifacts");

const store = /^postgres(ql)?:\/\//.test(db)
  ? await openPostgresStore(db, { schema: env.SWARM_BOARD_PG_SCHEMA })
  : await openSqliteStore(db);
const server = await startServer({ store, port, staticDir: existsSync(web) ? web : undefined, artifactsDir, stateDir });
console.log(`swarm-board: ${server.url} (db: ${/^postgres/.test(db) ? "postgres" : db})`);

const stop = async () => {
  await server.close();
  await store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
