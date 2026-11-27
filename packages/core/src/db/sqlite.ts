import Database from "better-sqlite3";
import type { Db, Sql } from "./sql.ts";

export function openSqliteDb(path: string): Db {
  const db = new Database(path);
  if (path !== ":memory:") db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  const sql: Sql = {
    async all(q, p = []) {
      return db.prepare(q).all(...p) as never[];
    },
    async get(q, p = []) {
      return db.prepare(q).get(...p) as never;
    },
    async run(q, p = []) {
      return db.prepare(q).run(...p).changes;
    },
  };

  // better-sqlite3 is synchronous but our transactions await between statements, and every
  // statement shares one connection. So everything — transactions and single statements — runs
  // through one promise chain; a stray statement can never land inside someone else's transaction.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn);
    chain = next.catch(() => undefined);
    return next;
  };
  return {
    backend: "sqlite",
    all: (q, p) => serial(() => sql.all(q, p)),
    get: (q, p) => serial(() => sql.get(q, p)),
    run: (q, p) => serial(() => sql.run(q, p)),
    transaction(fn) {
      return serial(async () => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const out = await fn(sql);
          db.exec("COMMIT");
          return out;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      });
    },
    exec(script) {
      return serial(async () => {
        db.exec(script);
      });
    },
    async close() {
      await chain;
      db.close();
    },
  };
}
