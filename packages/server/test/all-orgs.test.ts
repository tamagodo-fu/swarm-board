// The board over several orgs: one Inbox, one conversation, each write in the ledger of its own org. The same whether
// the orgs share a ledger or have one each.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_ORGS, openSqliteStore, type InboxItem, type Org, type Store, type Task } from "@swarm-board/core";
import { addChatFile, openStoreFromEnv, writeChiefOfStaffOrder } from "@swarm-board/cli";
import { createApp, type App } from "../src/index.ts";
import { DEF, SRC } from "./support.ts";

const KEYS = ["EX", "FX", "GX"];
const undo: Array<() => unknown> = [];
afterEach(async () => {
  while (undo.length) await undo.pop()!();
});

const LAYOUTS = {
  "one shared ledger, no table": null,
  "a table that puts every org in one file": { orgs: Object.fromEntries(KEYS.map((k) => [k, "board.db"])), entry: "board.db" },
  "a ledger per org": { orgs: Object.fromEntries(KEYS.map((k) => [k, `ledgers/${k.toLowerCase()}.db`])), entry: "ledgers/all.db" },
};

/** A review waiting in each org, EX's the oldest, on the ledgers the layout gives. */
async function board(layout: keyof typeof LAYOUTS) {
  const dir = mkdtempSync(join(tmpdir(), "sb-all-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "ledgers"));
  const table = LAYOUTS[layout];
  const fileOf = (key: string) => join(dir, table?.orgs[key] ?? "board.db");
  const orgs: Record<string, Org> = {};
  for (const key of KEYS) {
    const s = await openSqliteStore(fileOf(key));
    orgs[key] = await s.createOrg({ key, name: `Org ${key}` });
    await s.close();
  }
  if (table) {
    await (await openSqliteStore(join(dir, table.entry))).close();
    writeFileSync(join(dir, "ledgers.json"), JSON.stringify(table));
  }
  const store: Store = await openStoreFromEnv({ SWARM_BOARD_DB: join(dir, "board.db") });
  const stateDir = join(dir, "state");
  const app: App = createApp({ store, stateDir, pollMs: 20, sink: { send: async () => ({ delivered: "ledger" }) } });
  undo.push(async () => (app.close(), await store.close()));
  const tasks: Record<string, Task> = {};
  for (const key of KEYS) {
    const t = await store.createTask(orgs[key]!.id, { title: `${key} report`, definition: DEF, state: "Todo", attachments: SRC });
    await store.claimTask(t.id, { agent: "codex" });
    tasks[key] = await store.submitForReview(t.id, "codex", { output: { body: "done" } });
  }
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await app.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const out = (await res.json()) as T;
    expect(res.status, JSON.stringify(out)).toBeLessThan(300);
    return out;
  };
  /** What an org's own ledger file has, read past the board. */
  const inFile = async <T>(key: string, read: (s: Store) => Promise<T>) => {
    const s = await openSqliteStore(key === ALL_ORGS ? join(dir, table?.entry ?? "board.db") : fileOf(key));
    try {
      return await read(s);
    } finally {
      await s.close();
    }
  };
  return { dir, stateDir, store, app, orgs, tasks, call, inFile };
}

describe.each(Object.keys(LAYOUTS) as Array<keyof typeof LAYOUTS>)("the board over all orgs: %s", (layout) => {
  it("opens on every org at once, with what waits in all of them", async () => {
    const b = await board(layout);
    const rows = await b.call<Array<{ key: string; waiting: number }>>("GET", "/api/orgs");
    expect(rows.map((o) => [o.key, o.waiting])).toEqual([[ALL_ORGS, 3], ["EX", 1], ["FX", 1], ["GX", 1]]);
  });

  it("lists what waits in one line, each card with its org, in the Chief of Staff's one order", async () => {
    const b = await board(layout);
    const inbox = async (org: string) => (await b.call<Array<InboxItem & { org: string }>>("GET", `/api/orgs/${org}/inbox`)).map((i) => `${i.org} ${i.task.identifier}`);
    expect(await inbox("ALL")).toEqual(["EX EX-1", "FX FX-1", "GX GX-1"]);
    writeChiefOfStaffOrder(b.stateDir, ALL_ORGS, { order: ["GX-1", "EX-1"], arranged: true });
    expect(await inbox("ALL")).toEqual(["GX GX-1", "EX EX-1", "FX FX-1"]);
    expect(await inbox("FX")).toEqual(["FX FX-1"]);
  });

  it("writes what is done on a card into the ledger of its org only, and takes it back there", async () => {
    const b = await board(layout);
    const seqs = () => Promise.all(KEYS.map((k) => b.inFile(k, (s) => s.latestSeq(b.orgs[k]!.id))));
    const state = () => b.inFile("FX", async (s) => (await s.getTask("FX-1"))!.state.name);
    const before = await seqs();
    await b.call("POST", `/api/tasks/${b.tasks.FX!.id}/act`, { action: "go" });
    expect(await state()).toBe("Done");
    await b.call("POST", "/api/orgs/ALL/undo");
    expect(await state()).toBe("In Review");
    expect((await seqs()).map((n, i) => n > before[i]!)).toEqual([false, true, false]);
  });

  it("makes a task in the org it is for, and none in all of them", async () => {
    const b = await board(layout);
    const made = await b.call<Task>("POST", "/api/orgs/GX/tasks", { title: "new", url: "https://example.com/a" });
    expect(await b.inFile("GX", async (s) => (await s.getTask(made.id))?.identifier)).toBe("GX-2");
    const res = await b.app.request("/api/orgs/ALL/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x", url: "https://example.com/a" }) });
    expect(res.status).toBe(400);
  });

  it("has one conversation, whichever org is on screen, with what each org's own ledger says in between", async () => {
    const b = await board(layout);
    const id = "00000000-0000-4000-8000-000000000001";
    addChatFile(b.stateDir, (await b.store.getOrg(ALL_ORGS))!.id, id, "a.txt", Buffer.from("hello"));
    await b.call("POST", "/api/messages", { org: "EX", to: "chief-of-staff", body: "FX-1 はどう?", id });
    await b.store.addOrgMessage(b.orgs.GX!.id, { author: "chief-of-staff", body: "GX の runner の知らせ" });
    for (const org of ["ALL", "EX", "GX"]) {
      const lines = await b.call<Array<{ body: string; orgs: string[]; files?: Array<{ name: string }>; seq: number }>>("GET", `/api/orgs/${org}/conversation`);
      expect(lines.map((l) => [l.body, l.orgs])).toEqual([["FX-1 はどう?", ["FX"]], ["GX の runner の知らせ", ["GX"]]]);
      const file = await b.app.request(`/api/orgs/${org}/chat-files/${id}/${lines[0]!.files![0]!.name}`);
      expect(await file.text()).toBe("hello");
      expect(await b.call("GET", `/api/orgs/${org}/conversation?afterSeq=${lines[0]!.seq}`)).toHaveLength(1);
    }
    expect(await b.inFile(ALL_ORGS, async (s) => (await s.listOrgMessages((await s.getOrg(ALL_ORGS))!.id)).length)).toBe(1);
    expect(await b.inFile("EX", (s) => s.listOrgMessages(b.orgs.EX!.id))).toEqual([]);
  });

  it("takes a line for a task's agent from the screen over all orgs, into that task's history", async () => {
    const b = await board(layout);
    await b.call("POST", "/api/messages", { org: "ALL", to: b.tasks.GX!.id, body: "急がなくてよい" });
    expect(await b.inFile("GX", async (s) => (await s.listEvents(b.tasks.GX!.id)).at(-1)?.body)).toBe("急がなくてよい");
  });

  it("tells the screen of a change in any org", async () => {
    const b = await board(layout);
    for (const [org, change] of [
      ["ALL", () => b.store.comment(b.tasks.GX!.id, "x")],
      ["EX", async () => b.store.addOrgMessage((await b.store.getOrg(ALL_ORGS))!.id, { author: "you", body: "hi" })],
    ] as const) {
      const res = await b.app.request(`/api/orgs/${org}/stream`);
      const reader = res.body!.getReader();
      const next = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await next()).toContain("event: ready");
      await change();
      expect(await next()).toContain("event: change");
      await reader.cancel();
    }
  });
});

it("a board of one org has no ALL: it is as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-all-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openStoreFromEnv({ SWARM_BOARD_DB: join(dir, "board.db") });
  const app = createApp({ store });
  undo.push(async () => (app.close(), await store.close()));
  const org = await store.createOrg({ key: "EX", name: "Example" });
  expect(((await (await app.request("/api/orgs")).json()) as Org[]).map((o) => o.key)).toEqual(["EX"]);
  await app.request("/api/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ org: "EX", to: "chief-of-staff", body: "hello" }) });
  expect((await store.listOrgMessages(org.id)).map((m) => m.body)).toEqual(["hello"]);
  expect(existsSync(join(dir, "ledgers"))).toBe(false);
});
