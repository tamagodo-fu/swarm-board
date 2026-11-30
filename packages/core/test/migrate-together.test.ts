// The server and the runner start together and both migrate the same ledger file: one may apply a migration
// between the other's reading what is done and its applying it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.ts";
import { openSqliteDb } from "../src/db/sqlite.ts";
import type { Db } from "../src/db/sql.ts";

const opened: Db[] = [];
let dir = "";
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("migrating one ledger from two processes at once", () => {
  it("the one that comes second finds the work done", async () => {
    dir = mkdtempSync(join(tmpdir(), "sb-migrate-"));
    const path = join(dir, "board.db");
    const [late, early] = [openSqliteDb(path), openSqliteDb(path)];
    opened.push(late, early);
    // `late` has read what is done; `early` migrates everything before `late` applies its first one.
    let raced = false;
    const racing: Db = Object.assign(Object.create(late) as Db, {
      transaction: async <T>(fn: (tx: Parameters<Db["transaction"]>[0] extends (tx: infer X) => unknown ? X : never) => Promise<T>) => {
        if (!raced) (raced = true), await migrate(early);
        return late.transaction(fn);
      },
    });

    await migrate(racing);

    const versions = await late.all<{ version: string }>("SELECT version FROM schema_migrations");
    expect(versions.length).toBeGreaterThan(3);
    expect(raced).toBe(true);
  });
});
