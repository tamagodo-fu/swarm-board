// Open the board the environment points at: Postgres when SWARM_BOARD_DATABASE_URL is set, else a SQLite file.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { openPostgresStore, openSqliteStore, type Store } from "@swarm-board/core";

export const DEFAULT_DB = join(homedir(), ".local", "state", "swarm-board", "board.db");

export async function openStoreFromEnv(env: Record<string, string | undefined>): Promise<Store> {
  if (env.SWARM_BOARD_DATABASE_URL) {
    return openPostgresStore(env.SWARM_BOARD_DATABASE_URL, env.SWARM_BOARD_PG_SCHEMA ? { schema: env.SWARM_BOARD_PG_SCHEMA } : {});
  }
  const path = env.SWARM_BOARD_DB || DEFAULT_DB;
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return openSqliteStore(path);
}
