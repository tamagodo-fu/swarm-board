// @swarm-board/core — open a Store on SQLite (default, local) or Postgres (shared).
import { backupBeforeMigration } from "./db/backup.ts";
import { migrate } from "./db/migrate.ts";
import { openPostgresDb } from "./db/postgres.ts";
import type { Db } from "./db/sql.ts";
import { openSqliteDb } from "./db/sqlite.ts";
import { makeCtx } from "./store/context.ts";
import { agentApi } from "./store/agent.ts";
import { agentMoveApi } from "./store/agent-move.ts";
import { blockerApi } from "./store/blocker-api.ts";
import { resumeApi } from "./store/resume-on.ts";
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
export { backupSqlite, fileStamp, sqliteInUse, sqliteIntegrity } from "./db/backup.ts";
export { slackSendText } from "./slack-draft.ts";
export { copyOrg, orgFacts, orgIds, othersIn, removeLedger, splitLedger, type CopyOptions, type OrgFacts } from "./db/org-copy.ts";
export { attention } from "./attention.ts";
export { cruxFacts, type CruxFacts } from "./crux.ts";
export { SwarmBoardError } from "./errors.ts";
export { connectStore, LEDGER_SCHEMA, serveStore, type ConnectOptions, type Link } from "./remote.ts";
export { joinLedgers, type JoinOptions, type LedgerShelf } from "./ledgers.ts";
export { conversationOf, keptLines } from "./conversation.ts";
export { choreLabel, isChore } from "./chores.ts";
export { initiativeKeyOf, initiativesOf, progressOf, subtreeOf, tasksIn, reportWeekOf } from "./initiatives.ts";
export { contentHash, shownHash } from "./hash.ts";
export { HUMAN_MOVES, STATE_NAMES, STATE_TYPES, stateOf } from "./states.ts";

async function createStore(db: Db, opts: StoreOptions, beforeUpgrade?: (next: string) => Promise<void>): Promise<Store> {
  await migrate(db, opts.migrationsDir, beforeUpgrade);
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
    ...agentMoveApi(ctx),
    ...resumeApi(ctx),
    ...blockerApi(ctx),
    ...effectApi(ctx),
    ...undoApi(ctx),
    ...inboxApi(ctx),
    ...orgApi(ctx),
    ...searchApi(ctx),
  };
  return store;
}

/** `path` is a file path or ":memory:". A file is copied aside before a migration changes it. */
export async function openSqliteStore(path: string, opts: StoreOptions = {}): Promise<Store> {
  const keep = path === ":memory:" ? undefined : (next: string) => backupBeforeMigration(path, next, opts.now?.() ?? new Date());
  return createStore(openSqliteDb(path), opts, keep);
}

export async function openPostgresStore(connectionString: string, opts: StoreOptions = {}): Promise<Store> {
  return createStore(await openPostgresDb(connectionString, opts.schema), opts);
}
