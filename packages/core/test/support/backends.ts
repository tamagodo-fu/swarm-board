// Runs the same suite against SQLite, Postgres, and SQLite used from another machine (over a line link).
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { afterEach, inject } from "vitest";
import { connectStore, openPostgresStore, openSqliteStore, serveStore } from "../../src/index.ts";
import type { Store, StoreOptions } from "../../src/types.ts";

export interface Backend {
  name: string;
  skip: string | null;
  open(opts?: StoreOptions): Promise<Store>;
}

const opened: Store[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});

const pgUrl = inject("pgUrl");

export const backends: Backend[] = [
  {
    name: "sqlite",
    skip: null,
    async open(opts) {
      const s = await openSqliteStore(":memory:", opts);
      opened.push(s);
      return s;
    },
  },
  {
    name: "sqlite over a link",
    skip: null,
    async open(opts) {
      const ledger = await openSqliteStore(":memory:", opts);
      const s = connectStore(() => {
        const up = new PassThrough();
        const down = new PassThrough();
        void serveStore(ledger, up, down);
        return { readable: down, writable: up, end: () => (up.end(), down.end()) };
      }, { where: "test" });
      opened.push(ledger, s);
      return s;
    },
  },
  {
    name: "postgres",
    skip: pgUrl ? null : inject("pgSkipReason"),
    async open(opts) {
      // one schema per store, so tests never see each other's rows
      const schema = `t_${randomUUID().replaceAll("-", "")}`;
      const s = await openPostgresStore(pgUrl!, { ...opts, schema });
      opened.push(s);
      return s;
    },
  },
];

/** A source link, required to leave Triage. */
export const ATT = [{ url: "https://example.slack.com/archives/C001/p1", title: "source thread" }];

/** A controllable clock for leases, snoozes and landing delays. */
export function fakeClock(start = "2026-11-22T10:00:00.000Z") {
  let t = new Date(start).getTime();
  return {
    now: () => new Date(t),
    advance(ms: number) {
      t += ms;
    },
    iso: () => new Date(t).toISOString(),
  };
}
