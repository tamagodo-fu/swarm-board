// @swarm-board/core — open a Store on SQLite (default, local) or Postgres (shared).
import { migrate } from "./db/migrate.ts";
import { openPostgresDb } from "./db/postgres.ts";
import type { Db } from "./db/sql.ts";
import { openSqliteDb } from "./db/sqlite.ts";
import { makeCtx } from "./store/context.ts";
import { agentApi } from "./store/agent.ts";
import { effectApi } from "./store/effects.ts";
import { humanApi } from "./store/human.ts";
import { importApi } from "./store/import.ts";
import { initiativeApi } from "./store/initiatives.ts";
import { inboxApi } from "./store/inbox.ts";
import { orgApi } from "./store/org.ts";
import { ensureSearchIndex, searchApi } from "./store/search.ts";
import { taskApi } from "./store/tasks.ts";
import { undoApi } from "./store/undo.ts";
import type { Store, StoreOptions } from "./types.ts";

export * from "./types.ts";
export { attention } from "./attention.ts";
export { SwarmBoardError } from "./errors.ts";
export { initiativeKeyOf, initiativesOf, progressOf, subtreeOf, tasksIn, reportWeekOf } from "./initiatives.ts";
export { contentHash, shownHash } from "./hash.ts";
export { HUMAN_MOVES, STATE_NAMES, STATE_TYPES, stateOf } from "./states.ts";

async function createStore(db: Db, opts: StoreOptions): Promise<Store> {
  await migrate(db, opts.migrationsDir);
  await ensureSearchIndex(db);
  const ctx = makeCtx(db, opts);
  const store: Store = {
    backend: db.backend,
    close: () => db.close(),
    ...taskApi(ctx),
    ...importApi(ctx),
    ...initiativeApi(ctx),
    ...humanApi(ctx),
    ...agentApi(ctx),
    ...effectApi(ctx),
    ...undoApi(ctx),
    ...inboxApi(ctx),
    ...orgApi(ctx),
    ...searchApi(ctx),
  };
  return store;
}

/** `path` is a file path or ":memory:". */
export async function openSqliteStore(path: string, opts: StoreOptions = {}): Promise<Store> {
  return createStore(openSqliteDb(path), opts);
}

export async function openPostgresStore(connectionString: string, opts: StoreOptions = {}): Promise<Store> {
  return createStore(await openPostgresDb(connectionString, opts.schema), opts);
}
