import { homedir } from "node:os";
import { join } from "node:path";
import { openPostgresStore, openSqliteStore, type Store } from "@swarm-board/core";

/** Same location rules as the `sb` CLI: SWARM_BOARD_DATABASE_URL (Postgres) or SWARM_BOARD_DB (SQLite). */
export function openStoreFromEnv(env: NodeJS.ProcessEnv): Promise<Store> {
  if (env.SWARM_BOARD_DATABASE_URL) {
    return openPostgresStore(env.SWARM_BOARD_DATABASE_URL, env.SWARM_BOARD_PG_SCHEMA ? { schema: env.SWARM_BOARD_PG_SCHEMA } : {});
  }
  return openSqliteStore(env.SWARM_BOARD_DB || join(homedir(), ".local/state/swarm-board/board.db"));
}
