// Which ledger each org is in: the table beside the SWARM_BOARD_DB file, read by everything that opens a ledger.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_ORGS, openSqliteStore, type Store } from "@swarm-board/core";
import { ledgerFiles, ledgerOf, openStoreFromEnv, readLedgerTable } from "../src/index.ts";

const open: Store[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});
const keep = (s: Store) => (open.push(s), s);

/** A folder with a ledger file per name, each holding the given orgs, and (when given) the table. */
async function folder(files: Record<string, string[]>, table?: object) {
  const dir = mkdtempSync(join(tmpdir(), "sb-table-"));
  mkdirSync(join(dir, "ledgers"));
  for (const [file, keys] of Object.entries(files)) {
    const s = await openSqliteStore(join(dir, file));
    for (const key of keys) await s.createOrg({ key, name: `Org ${key}` });
    await s.close();
  }
  if (table) writeFileSync(join(dir, "ledgers.json"), JSON.stringify(table));
  return { dir, env: { SWARM_BOARD_DB: join(dir, "board.db") } };
}

describe("the table of ledgers", () => {
  it("without one, every org is in the SWARM_BOARD_DB file, and ALL too", async () => {
    const { env } = await folder({ "board.db": ["EX", "FX"] });
    const store = keep(await openStoreFromEnv(env));
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX", "FX"]);
    expect((await store.getOrg(ALL_ORGS))?.key).toBe(ALL_ORGS);
    await store.createOrg({ key: "GX", name: "Another" });
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX", "FX", "GX"]);
    expect(readLedgerTable(env.SWARM_BOARD_DB)).toBeNull();
  });

  it("opens each org's own file, and none of the old one", async () => {
    const { dir, env } = await folder({ "ledgers/ex.db": ["EX"], "ledgers/fx.db": ["FX"], "ledgers/all.db": [] }, { orgs: { EX: "ledgers/ex.db", FX: "ledgers/fx.db" }, entry: "ledgers/all.db" });
    const store = keep(await openStoreFromEnv(env));
    const fx = (await store.getOrg("FX"))!;
    await store.createTask(fx.id, { title: "only here" });
    const all = (await store.getOrg(ALL_ORGS))!;
    expect((await store.listTasks(all.id)).map((t) => t.identifier)).toEqual(["FX-1"]);
    expect(existsSync(join(dir, "board.db"))).toBe(false);
    const own = keep(await openSqliteStore(join(dir, "ledgers/fx.db")));
    expect((await own.getTask("FX-1"))?.title).toBe("only here");
  });

  it("works the same with every org named in one file", async () => {
    const { env } = await folder({ "board.db": ["EX", "FX"] }, { orgs: { EX: "board.db", FX: "board.db" }, entry: "board.db" });
    const store = keep(await openStoreFromEnv(env));
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX", "FX"]);
    expect((await store.getOrg(ALL_ORGS))?.key).toBe(ALL_ORGS);
  });

  it("gives a new org a file of its own, which only the owner reads, and names it in the table", async () => {
    const { dir, env } = await folder({ "ledgers/ex.db": ["EX"], "ledgers/all.db": [] }, { orgs: { EX: "ledgers/ex.db" }, entry: "ledgers/all.db" });
    const store = keep(await openStoreFromEnv(env));
    await store.createOrg({ key: "NEW", name: "New" });
    expect(JSON.parse(readFileSync(join(dir, "ledgers.json"), "utf8"))).toEqual({ orgs: { EX: "ledgers/ex.db", NEW: "ledgers/new.db" }, entry: "ledgers/all.db" });
    expect(statSync(join(dir, "ledgers/new.db")).mode & 0o777).toBe(0o600);
    expect((await store.listOrgs()).map((o) => o.key).sort()).toEqual(["EX", "NEW"]);
  });

  it("follows a table that changes while the board is open", async () => {
    const { dir, env } = await folder({ "ledgers/ex.db": ["EX"], "ledgers/fx.db": ["FX"], "ledgers/all.db": [] }, { orgs: { EX: "ledgers/ex.db" }, entry: "ledgers/all.db" });
    const store = keep(await openStoreFromEnv(env));
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
    writeFileSync(join(dir, "ledgers.json"), JSON.stringify({ orgs: { EX: "ledgers/ex.db", FX: "ledgers/fx.db" }, entry: "ledgers/all.db" }));
    expect((await store.listOrgs()).map((o) => o.key).sort()).toEqual(["EX", "FX"]);
  });

  it("stops on a table it cannot read, and on a file that is gone: never falls back to another ledger or an empty one", async () => {
    const broken = await folder({ "board.db": ["EX"] });
    writeFileSync(join(broken.dir, "ledgers.json"), "{ not json");
    await expect((async () => keep(await openStoreFromEnv(broken.env)).listOrgs())()).rejects.toThrow(/ledgers\.json/);
    for (const bad of [{}, { orgs: { ex: "a.db" } }, { orgs: { EX: 3 } }, { orgs: { [ALL_ORGS]: "a.db" } }, { orgs: { EX: "postgres://h/db" } }]) {
      writeFileSync(join(broken.dir, "ledgers.json"), JSON.stringify(bad));
      expect(() => readLedgerTable(broken.env.SWARM_BOARD_DB), JSON.stringify(bad)).toThrow(/ledgers\.json/);
    }

    const { dir, env } = await folder({}, { orgs: { EX: "ledgers/ex.db" } });
    const store = keep(await openStoreFromEnv(env));
    await expect(store.getTask("EX-1")).rejects.toThrow(/no ledger at .*ex\.db/);
    expect(existsSync(join(dir, "ledgers/ex.db"))).toBe(false);
  });

  it("goes on with the other orgs while the file of one is gone", async () => {
    const { env } = await folder({ "ledgers/ex.db": ["EX"], "ledgers/all.db": [] }, { orgs: { EX: "ledgers/ex.db", FX: "ledgers/fx.db" }, entry: "ledgers/all.db" });
    const store = keep(await openStoreFromEnv(env));
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
    expect(await store.inboxQueue((await store.getOrg(ALL_ORGS))!.id)).toEqual([]);
  });

  it("keeps every change when several processes change it at once", async () => {
    const { dir, env } = await folder({}, { orgs: {} });
    const change = `
      const { updateLedgerTable } = await import(${JSON.stringify(join(import.meta.dirname, "../src/ledger-table.ts"))});
      const [db, key] = process.argv.slice(1);
      for (let i = 0; i < 25; i++) updateLedgerTable(db, (t) => ({ ...t, orgs: { ...t.orgs, [key + i]: "ledgers/x.db" } }));`;
    const codes = await Promise.all(["A", "B", "C"].map((key) => new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", change, env.SWARM_BOARD_DB, key], { stdio: "inherit" }).on("exit", done))));
    expect(codes).toEqual([0, 0, 0]);
    expect(Object.keys(readLedgerTable(env.SWARM_BOARD_DB)!.orgs)).toHaveLength(75);
    expect(readdirSync(dir).sort()).toEqual(["ledgers", "ledgers.json"]);
  });

  it("stops where the table itself is gone, rather than show a new, empty board", async () => {
    const { dir, env } = await folder({ "ledgers/ex.db": ["EX"] });
    await expect(openStoreFromEnv(env)).rejects.toThrow(/ledgers\.json is gone/);
    expect(existsSync(join(dir, "board.db"))).toBe(false);
  });

  it("opens for one org only with SWARM_BOARD_ONLY_ORG", async () => {
    for (const table of [undefined, { orgs: { EX: "board.db", FX: "board.db" }, entry: "board.db" }]) {
      const { env } = await folder({ "board.db": ["EX", "FX"] }, table);
      const whole = keep(await openStoreFromEnv(env));
      await whole.createTask((await whole.getOrg("FX"))!.id, { title: "not for EX" });
      const store = keep(await openStoreFromEnv({ ...env, SWARM_BOARD_ONLY_ORG: "EX" }));
      expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
      expect(await store.getTask("FX-1")).toBeNull();
      expect(await store.getOrg(ALL_ORGS)).toBeNull();
    }
  });

  it("says where an org's ledger is, and names every ledger file for those that keep agents off them", async () => {
    const { dir, env } = await folder({ "ledgers/ex.db": ["EX"], "ledgers/all.db": [] }, { orgs: { EX: "ledgers/ex.db", FX: "ssh://board-host" }, entry: "ledgers/all.db" });
    expect(ledgerOf(env, "EX")).toEqual({ kind: "sqlite", path: join(dir, "ledgers/ex.db") });
    expect(ledgerOf(env, "FX")).toEqual({ kind: "ssh", host: "board-host", command: "sb ledger-serve" });
    expect(ledgerOf(env, "NOPE")).toBeNull();
    expect(ledgerFiles(env)).toEqual([join(dir, "board.db"), join(dir, "ledgers/ex.db"), join(dir, "ledgers/all.db")]);
    expect(ledgerOf({ SWARM_BOARD_DB: "/tmp/none/board.db" }, "EX")).toEqual({ kind: "sqlite", path: "/tmp/none/board.db" });
  });
});
