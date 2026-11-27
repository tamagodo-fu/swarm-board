import { describe, expect, it } from "vitest";
import { backends } from "./support/backends.ts";

describe.each(backends)("importTask ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("imports a task in any state, keeping its timestamps and output", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.importTask(org.id, {
      externalId: "tracker:1209876543",
      title: "send the updated list",
      state: "In Review",
      output: { body: "draft reply" },
      createdAt: "2026-11-20T01:00:00.000Z",
      startedAt: "2026-11-21T01:00:00.000Z",
    });
    expect(t).toMatchObject({
      identifier: "EX-1",
      externalId: "tracker:1209876543",
      state: { name: "In Review", type: "started" },
      output: { body: "draft reply" },
      createdAt: "2026-11-20T01:00:00.000Z",
      startedAt: "2026-11-21T01:00:00.000Z",
    });
    expect((await s.listEvents(t.id)).map((e) => e.type)).toEqual(["imported"]);
    expect((await s.inboxQueue(org.id)).map((i) => [i.task.id, i.kind])).toEqual([[t.id, "review"]]);
  });

  it_("importing the same external id twice keeps one task and applies the latest data", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const first = await s.importTask(org.id, { externalId: "tracker:1", title: "v1", state: "In Progress" });
    const again = await s.importTask(org.id, {
      externalId: "tracker:1",
      title: "v2",
      state: "Done",
      completedAt: "2026-11-21T09:00:00.000Z",
    });
    expect(again.id).toBe(first.id);
    expect(again.identifier).toBe("EX-1");
    expect(again).toMatchObject({ title: "v2", state: { name: "Done" }, completedAt: "2026-11-21T09:00:00.000Z" });
    expect(await s.listTasks(org.id, { includeCanceled: true })).toHaveLength(1);
    expect((await s.createTask(org.id, { title: "next" })).identifier).toBe("EX-2");
  });

  it_("keeps external ids per org", async () => {
    const s = await b.open();
    const a = await s.createOrg({ key: "EX", name: "Example" });
    const c = await s.createOrg({ key: "PER", name: "Personal" });
    const x = await s.importTask(a.id, { externalId: "tracker:1", title: "x", state: "Todo" });
    const y = await s.importTask(c.id, { externalId: "tracker:1", title: "y", state: "Todo" });
    expect(x.id).not.toBe(y.id);
    expect(y.identifier).toBe("PER-1");
  });

  it_("an imported In Progress task has no lease, so the runner can pick it up", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.importTask(org.id, { externalId: "tracker:2", title: "w", state: "In Progress" });
    expect(t.lease).toBeNull();
    expect((await s.listClaimable(org.id)).map((x) => x.id)).toEqual([t.id]);
  });

  it_("needs an external id", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await expect(s.importTask(org.id, { externalId: " ", title: "x", state: "Done" })).rejects.toMatchObject({ code: "validation" });
  });
});
