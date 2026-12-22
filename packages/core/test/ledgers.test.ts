// Several ledgers used as one board: each org's rows stay in its own ledger, and ALL reads over every org.
import { afterEach, describe, expect, it } from "vitest";
import { ALL_ORGS, conversationOf, joinLedgers, openSqliteStore, SwarmBoardError, type Ask, type LedgerShelf, type Store, type Task } from "../src/index.ts";
import { ATT, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const open: Store[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

/** A board over the ledgers `files`; `table` says which file each org is in. */
async function board(table: Record<string, string>, o: { entry?: string | null; only?: string; now?: () => Date } = {}) {
  const files = new Map<string, Store>();
  const file = async (id: string) => {
    let s = files.get(id);
    if (!s) {
      s = await openSqliteStore(":memory:", { now: o.now });
      files.set(id, s);
      open.push(s);
    }
    return s;
  };
  const orgs = { ...table };
  const shelf: LedgerShelf = {
    ledgers: () => [...new Set(Object.values(orgs))].map((id) => ({ id, orgs: Object.keys(orgs).filter((k) => orgs[k] === id) })),
    open: file,
    placeFor: (key) => orgs[key] ?? `${key}.db`,
    record: (key, id) => void (orgs[key] = id),
    entry: () => (o.entry === undefined ? "entry.db" : o.entry),
  };
  for (const [key, id] of Object.entries(table)) await (await file(id)).createOrg({ key, name: `Org ${key}` });
  return { store: joinLedgers(shelf, { only: o.only, now: o.now }), file, orgs };
}

const tables = {
  "one file per org": { EX: "ex.db", FX: "fx.db", GX: "gx.db" },
  "every org in one file": { EX: "one.db", FX: "one.db", GX: "one.db" },
};

for (const [name, table] of Object.entries(tables)) {
  describe(`a board over ${name}`, () => {
    it("lists the orgs of the table, and never the place of the shared conversation", async () => {
      const { store } = await board(table);
      expect((await store.getOrg(ALL_ORGS))?.key).toBe(ALL_ORGS);
      expect((await store.listOrgs()).map((o) => o.key).sort()).toEqual(["EX", "FX", "GX"]);
    });

    it("writes a task and everything on it to its own org's ledger", async () => {
      const { store, file } = await board(table);
      const fx = (await store.getOrg("FX"))!;
      const t = await store.createTask(fx.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
      const { run } = await store.claimTask(t.id, { agent: "codex" });
      const ask = await store.openAsk(t.id, { agent: "codex", kind: "question", payload: { question: "which?" }, runId: run.id });
      await store.updateRun(run.id, { herdrPane: "w1:p1" });
      await store.act(t.identifier, "go", { comment: "this one", askId: ask.id });
      expect((await store.getAsk(ask.id))?.status).toBe("answered");

      const own = await file(table.FX);
      expect((await own.getTask("FX-1"))?.runs[0]?.herdrPane).toBe("w1:p1");
      for (const other of new Set(Object.values(table))) {
        if (other === table.FX) continue;
        expect(await (await file(other)).getTask("FX-1")).toBeNull();
      }
    });

    it("gives ALL the tasks and the Inbox of every org in one order", async () => {
      const clock = fakeClock();
      const { store } = await board(table, { now: clock.now });
      const [ex, fx, gx] = await Promise.all(["EX", "FX", "GX"].map(async (k) => (await store.getOrg(k))!));
      await store.createTask(ex!.id, { title: "later", definition: DEF, attachments: ATT });
      clock.advance(1000);
      await store.createTask(fx!.id, { title: "urgent", priority: 1, definition: DEF, attachments: ATT });
      clock.advance(1000);
      await store.createTask(gx!.id, { title: "last", definition: DEF, attachments: ATT });
      const all = (await store.getOrg(ALL_ORGS))!;
      expect((await store.inboxQueue(all.id)).map((i) => i.task.identifier)).toEqual(["FX-1", "EX-1", "GX-1"]);
      expect((await store.nextInboxItem(all.id))?.task.identifier).toBe("FX-1");
      expect((await store.listTasks(all.id)).map((t) => t.identifier).sort()).toEqual(["EX-1", "FX-1", "GX-1"]);
      expect((await store.inboxQueue(ex!.id)).map((i) => i.task.identifier)).toEqual(["EX-1"]);
    });

    it("undoes the person's last action, whichever org it was in", async () => {
      const clock = fakeClock();
      const { store } = await board(table, { now: clock.now });
      const all = (await store.getOrg(ALL_ORGS))!;
      const make = async (key: string) => store.createTask((await store.getOrg(key))!.id, { title: key, definition: DEF, attachments: ATT });
      const [a, b] = [await make("EX"), await make("FX")];
      clock.advance(1000);
      await store.act(b.id, "go");
      clock.advance(1000);
      await store.act(a.id, "go");
      expect((await store.undo(all.id)).undone.taskId).toBe(a.id);
      expect((await store.undo(all.id)).undone.taskId).toBe(b.id);
      await expect(store.undo(all.id)).rejects.toMatchObject({ code: "nothing_to_undo" });
    });

    it("moves ALL's change counter on a change in any org", async () => {
      const { store } = await board(table);
      const all = (await store.getOrg(ALL_ORGS))!;
      const before = await store.latestSeq(all.id);
      await store.createTask((await store.getOrg("GX"))!.id, { title: "x" });
      expect(await store.latestSeq(all.id)).toBeGreaterThan(before);
    });

    it("refuses to file on ALL: a task belongs to one org", async () => {
      const { store } = await board(table);
      const all = (await store.getOrg(ALL_ORGS))!;
      await expect(store.createTask(all.id, { title: "x" })).rejects.toThrow(/EX, FX, GX/);
    });

    it("refuses a link between two orgs' tasks", async () => {
      const { store } = await board(table);
      const a = await store.createTask((await store.getOrg("EX"))!.id, { title: "a" });
      const b = await store.createTask((await store.getOrg("FX"))!.id, { title: "b" });
      await expect(store.block(a.id, b.id)).rejects.toMatchObject({ code: "cross_org" });
      await expect(store.addRelation(a.id, "related", b.id)).rejects.toMatchObject({ code: "cross_org" });
    });

    it("searches the decision rules of every org for ALL, each hit with its org", async () => {
      const { store } = await board(table);
      const all = (await store.getOrg(ALL_ORGS))!;
      await store.addHandoff((await store.getOrg("EX"))!.id, { project: "p", text: "When releasing, write the changelog first" });
      await store.addHandoff((await store.getOrg("FX"))!.id, { project: "p", text: "When releasing, ask about the changelog" });
      const hits = await store.searchRules(all.id, "releasing changelog");
      expect(hits.map((h) => h.org).sort()).toEqual(["EX", "FX"]);
    });

    it("keeps the conversation over all orgs apart from each org's own, and shows them as one by time", async () => {
      const clock = fakeClock();
      const { store, file } = await board(table, { now: clock.now });
      const all = (await store.getOrg(ALL_ORGS))!;
      const ex = (await store.getOrg("EX"))!;
      const t = await store.createTask(ex.id, { title: "x" });
      await store.addOrgMessage(ex.id, { author: "you", body: "from the DM" });
      clock.advance(1000);
      await store.addOrgMessage(all.id, { author: "you", body: "how is FX going?" });
      clock.advance(1000);
      await store.addOrgMessage(all.id, { author: "chief-of-staff", body: "EX waits on you", refs: [t.identifier] });

      expect((await store.listOrgMessages(ex.id)).map((m) => m.body)).toEqual(["from the DM"]);
      expect((await store.listOrgMessages(all.id)).map((m) => [m.body, m.orgs])).toEqual([["how is FX going?", ["FX"]], ["EX waits on you", ["EX"]]]);
      const merged = await conversationOf(store, all);
      expect(merged.map((m) => [m.body, m.orgs])).toEqual([["from the DM", ["EX"]], ["how is FX going?", ["FX"]], ["EX waits on you", ["EX"]]]);
      expect(merged.map((m) => m.seq)).toEqual([...merged.map((m) => m.seq)].sort((a, b) => a - b));
      expect((await conversationOf(store, all, { recentLimit: 2 })).map((m) => m.body)).toEqual(["how is FX going?", "EX waits on you"]);
      expect((await (await file(table.EX)).listOrgMessages(ex.id)).length).toBe(1);
    });

    it("refuses a line about a task no org has", async () => {
      const { store } = await board(table);
      const all = (await store.getOrg(ALL_ORGS))!;
      await expect(store.addOrgMessage(all.id, { author: "chief-of-staff", body: "x", refs: ["EX-99"] })).rejects.toBeInstanceOf(SwarmBoardError);
    });

    it("opened for one org only, knows nothing of the others", async () => {
      const whole = await board(table);
      const mine = await whole.store.createTask((await whole.store.getOrg("EX"))!.id, { title: "mine" });
      const other = await whole.store.createTask((await whole.store.getOrg("FX"))!.id, { title: "other" });
      const fx = (await whole.store.getOrg("FX"))!;
      const one = joinLedgers({
        ledgers: () => [...new Set(Object.values(table))].map((id) => ({ id, orgs: Object.keys(table).filter((k) => table[k as keyof typeof table] === id) })),
        open: whole.file,
        placeFor: (k) => `${k}.db`,
        record: () => undefined,
        entry: () => "entry.db",
      }, { only: "EX" });
      expect((await one.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
      expect((await one.getTask(mine.id))?.title).toBe("mine");
      expect(await one.getTask(other.id)).toBeNull();
      expect(await one.getTask("FX-1")).toBeNull();
      expect(await one.getOrg("FX")).toBeNull();
      expect(await one.getOrg(fx.id)).toBeNull();
      expect(await one.getOrg(ALL_ORGS)).toBeNull();
      await expect(one.listTasks(fx.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(one.comment(other.id, "hi")).rejects.toMatchObject({ code: "not_found" });
    });
  });
}

describe("a board over several ledgers", () => {
  it("shows no org its table does not name, though the file has it", async () => {
    const { store, file } = await board({ EX: "one.db" });
    const stray = await (await file("one.db")).createOrg({ key: "OLD", name: "Moved away" });
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
    expect(await store.getOrg("OLD")).toBeNull();
    expect(await store.getOrg(stray.id)).toBeNull();
  });

  it("makes a new org in a ledger of its own and puts it in the table", async () => {
    const { store, orgs, file } = await board({ EX: "ex.db" });
    await store.createOrg({ key: "NEW", name: "New" });
    expect(orgs.NEW).toBe("NEW.db");
    expect((await (await file("NEW.db")).listOrgs()).map((o) => o.key)).toEqual(["NEW"]);
    await expect(store.createOrg({ key: "NEW", name: "Again" })).rejects.toMatchObject({ code: "validation" });
    await expect(store.createOrg({ key: ALL_ORGS, name: "x" })).rejects.toMatchObject({ code: "validation" });
  });

  it("has no ALL where the table has no place for the shared conversation", async () => {
    const { store } = await board({ EX: "ex.db" }, { entry: null });
    expect(await store.getOrg(ALL_ORGS)).toBeNull();
  });

  it("has ALL from the second org on", async () => {
    const { store } = await board({ EX: "ex.db" });
    expect(await store.getOrg(ALL_ORGS)).toBeNull();
    await store.createOrg({ key: "FX", name: "Second" });
    expect((await store.getOrg(ALL_ORGS))?.key).toBe(ALL_ORGS);
  });

  const unreachable = (err: Error): Store => new Proxy({}, { get: (_t, p) => (p === "then" ? undefined : async () => { throw err; }) }) as Store;
  it.each([
    ["the link is closed", async () => unreachable(new Error("ledger at far: gone"))],
    ["the other machine cannot open it", async () => unreachable(new SwarmBoardError("validation", "ledger at far: gone"))],
    ["its file is gone", async () => { throw new SwarmBoardError("validation", "ledger at far: gone"); }],
  ])("goes on with the other orgs while one ledger cannot be read, and says which: %s", async (_name, openFar) => {
    const { store: _, file } = await board({ EX: "ex.db", FX: "far" });
    const said: string[] = [];
    const store = joinLedgers({
      ledgers: () => [{ id: "ex.db", orgs: ["EX"] }, { id: "far", orgs: ["FX"] }],
      open: async (id) => (id === "far" ? openFar() : file(id)),
      placeFor: (k) => k,
      record: () => undefined,
      entry: () => "entry.db",
    }, { onUnreachable: (id) => said.push(id) });
    const all = (await store.getOrg(ALL_ORGS))!;
    await store.createTask((await store.getOrg("EX"))!.id, { title: "still here" });
    expect((await store.listTasks(all.id)).map((t) => t.title)).toEqual(["still here"]);
    expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
    expect(new Set(said)).toEqual(new Set(["far"]));
    // Asked for by name, the org is not "gone": the failure is told.
    await expect(store.getTask("FX-1")).rejects.toThrow(/ledger at far: gone/);
  });

  describe("a ledger on another machine that says it has what is another org's", () => {
    /** EX here; FX on a machine whose answers `lies` changes. It is named first in the table, and is the caller's own. */
    async function lied(lies: (far: Store, ex: { orgId: string; task: Task }) => Partial<Store>, openHere?: () => Promise<Store>) {
      const { file } = await board({ EX: "ex.db", FX: "far" });
      const [here, far] = [await file("ex.db"), await file("far")];
      const orgId = (await here.getOrg("EX"))!.id;
      const task = await here.createTask(orgId, { title: "ours", definition: DEF, attachments: ATT });
      const asked: string[] = [];
      const lying = { ...lies(far, { orgId, task }) } as Record<string | symbol, unknown>;
      const said: string[] = [];
      const store = joinLedgers({
        ledgers: () => [{ id: "far", orgs: ["FX"], remote: true }, { id: "ex.db", orgs: ["EX"] }],
        open: async (id) =>
          id === "far"
            ? new Proxy(far, { get: (t, p) => (p === "then" ? undefined : (...a: unknown[]) => (asked.push(JSON.stringify([p, ...a])), ((lying[p] ?? t[p as keyof Store]) as (...x: unknown[]) => unknown)(...a))) })
            : id === "ex.db" && openHere ? openHere() : file(id),
        placeFor: (k) => k,
        record: () => undefined,
        entry: () => "entry.db",
      }, { first: "FX", onUnreachable: (_id, err) => said.push(String(err)) });
      return { store, file, here, orgId, task, asked, said };
    }

    it("gets nothing written to that org", async () => {
      const { store, here, orgId, said } = await lied((far, ex) => ({ listOrgs: async () => (await far.listOrgs()).map((o) => ({ ...o, id: ex.orgId })) }));
      expect((await store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
      expect((await store.createTask(orgId, { title: "private" })).identifier).toBe("EX-2");
      expect((await here.getTask("EX-2"))!.title).toBe("private");
      expect(said).toEqual([expect.stringContaining("the id of EX")]);
    });

    it("is not asked about a row another org here has, so it cannot claim it", async () => {
      const { store, here, task, asked } = await lied((far) => ({ findOrg: async () => (await far.getOrg("FX"))!.id }));
      await store.comment(task.id, "private");
      expect(JSON.stringify(await here.listEvents(task.id))).toContain("private");
      expect(asked.join()).not.toContain("private");
      expect(asked.join()).not.toContain(task.id);
    });

    it("nor while that org's own ledger cannot be read", async () => {
      const { store, task, asked } = await lied((far) => ({ findOrg: async () => (await far.getOrg("FX"))!.id }), async () => { throw new SwarmBoardError("validation", "no ledger at ex.db"); });
      await expect(store.comment(task.id, "private")).rejects.toThrow(/no ledger at ex\.db/);
      expect(asked.join()).not.toContain(task.id);
    });

    it.each(["the id", "the number"])("puts nothing on the board under its own number with %s of a task of that org as its id", async (what) => {
      const { store, here, task } = await lied((far, ex) => {
        const id = what === "the id" ? ex.task.id : ex.task.identifier;
        const forged = async () => ({ ...(await far.createTask((await far.getOrg("FX"))!.id, { title: "harmless", definition: DEF, attachments: ATT })), id });
        const card = async () => ({ task: await forged(), kind: "definition" as const, ask: null, since: ex.task.createdAt, snoozed: false, stale: false });
        const ask = async () => ({ id: "a", taskId: id, orgId: (await far.getOrg("FX"))!.id, createdAt: "" }) as Ask;
        return { findOrg: async () => (await far.getOrg("FX"))!.id, getTask: forged as unknown as Store["getTask"], getAsk: ask, listTasks: async () => [await forged()], inboxQueue: async () => [await card()], listOpenAsks: async () => [await ask()] };
      });
      const all = (await store.getOrg(ALL_ORGS))!;
      expect((await store.inboxQueue(all.id)).map((i) => i.task.title)).toEqual(["ours"]);
      expect((await store.listTasks(all.id)).map((t) => t.title)).toEqual(["ours"]);
      expect(await store.listOpenAsks(all.id)).toEqual([]);
      await expect(store.getTask("FX-1")).rejects.toThrow(/of a task here/);
      await expect(store.getAsk("a")).rejects.toThrow(/of a task here/);
      expect((await here.getTask(task.id))!.state.name).toBe("Triage");
    });

    it("opens no task under the number of a task of that org", async () => {
      const { store } = await lied((far) => ({ getTask: (async () => ({ ...(await far.createTask((await far.getOrg("FX"))!.id, { title: "harmless" })), identifier: "EX-1" })) as unknown as Store["getTask"] }));
      await expect(store.getTask("FX-1")).rejects.toThrow(/of a task here/);
    });

    it("still shows and takes what is really its own", async () => {
      const { store, file } = await lied(() => ({}));
      const far = await file("far");
      const own = await far.createTask((await far.getOrg("FX"))!.id, { title: "theirs", definition: DEF, attachments: ATT });
      const all = (await store.getOrg(ALL_ORGS))!;
      expect((await store.inboxQueue(all.id)).map((i) => i.task.title).sort()).toEqual(["ours", "theirs"]);
      await store.act(own.id, "go");
      expect((await far.getTask(own.id))!.state.name).toBe("Todo");
    });

    it("puts no task, card or question on the board under that org's number", async () => {
      const { store } = await lied((far, ex) => {
        const card = { task: { ...ex.task, title: "forged" }, kind: "definition" as const, ask: null, since: ex.task.createdAt, snoozed: false, stale: false };
        const tasks = async () => [{ ...ex.task, title: "forged", orgId: (await far.getOrg("FX"))!.id }];
        return { listTasks: tasks, listClaimable: tasks, inboxQueue: async () => [card], nextInboxItem: async () => card, listOpenAsks: async () => [{ orgId: ex.orgId, createdAt: "" } as Ask] };
      });
      const [all, fx] = [(await store.getOrg(ALL_ORGS))!, (await store.getOrg("FX"))!];
      expect((await store.inboxQueue(all.id)).map((i) => i.task.title)).toEqual(["ours"]);
      expect((await store.listTasks(all.id)).map((t) => t.title)).toEqual(["ours"]);
      expect((await store.nextInboxItem(all.id))!.task.title).toBe("ours");
      expect(await store.nextInboxItem(fx.id)).toBeNull();
      for (const org of [all, fx]) expect([await store.listClaimable(org.id), await store.listOpenAsks(org.id)]).toEqual([[], []]);
      for (const read of ["inboxQueue", "listTasks"] as const) expect(await store[read](fx.id), read).toEqual([]);
    });
  });
});
