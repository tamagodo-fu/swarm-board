import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openSqliteStore } from "../src/index.ts";
import { ATT, backends } from "./support/backends.ts";

describe.each(backends)("catalog and task fields ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("keeps Linear-shaped fields, projects by directory name, and parent/children", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const parent = await s.createTask(org.id, { title: "parent" });
    const t = await s.createTask(org.id, {
      title: "send the updated list",
      description: "**background**",
      priority: 2,
      estimate: 1.5,
      dueDate: "2026-11-30",
      assignee: "you",
      delegate: "claude-code",
      initiative: "example-company/KR1-1",
      project: "example-hub",
      labels: ["slack"],
      parentId: parent.id,
      attachments: [{ url: "https://example.slack.com/p3", title: "thread", quote: "please share" }],
      premises: ["3 people for corporate"],
    });
    expect(t).toMatchObject({
      description: "**background**",
      priority: 2,
      estimate: 1.5,
      dueDate: "2026-11-30",
      delegate: "claude-code",
      project: "example-hub",
      labels: ["slack"],
      attachments: [{ url: "https://example.slack.com/p3", title: "thread", quote: "please share" }],
      premises: ["3 people for corporate"],
    });
    expect((await s.getTask(parent.id))!.children).toEqual([t.id]);
    expect((await s.listProjects(org.id)).map((p) => p.name)).toEqual(["example-hub"]);
    expect((await s.listTasks(org.id, { project: "example-hub" })).map((x) => x.id)).toEqual([t.id]);
    expect((await s.listTasks(org.id, { states: ["Triage"], delegate: "claude-code" })).map((x) => x.id)).toEqual([t.id]);

    await expect(s.createTask(org.id, { title: "x", priority: 9 as 0 })).rejects.toMatchObject({ code: "validation" });
    await expect(s.createTask(org.id, { title: "x", dueDate: "30/11" })).rejects.toMatchObject({ code: "validation" });
    await expect(s.createTask(org.id, { title: " " })).rejects.toMatchObject({ code: "validation" });
    await expect(s.createTask(org.id, { title: "x", state: "Todo" }, { kind: "agent", name: "codex" })).rejects.toMatchObject({ code: "missing_definition" });
  });

  it_("never relates tasks across orgs", async () => {
    const s = await b.open();
    const a = await s.createOrg({ key: "EX", name: "Example" });
    const c = await s.createOrg({ key: "PER", name: "Personal" });
    const x = await s.createTask(a.id, { title: "x" });
    const y = await s.createTask(c.id, { title: "y" });
    await expect(s.addRelation(x.id, "blocks", y.id)).rejects.toMatchObject({ code: "cross_org" });
    await expect(s.createTask(c.id, { title: "z", parentId: x.id })).rejects.toMatchObject({ code: "cross_org" });
  });

  it_("registers agents per org", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await s.registerAgent(org.id, { name: "codex", config: { model: "x" } });
    await s.registerAgent(org.id, { name: "codex", config: { model: "y" } });
    expect(await s.listAgents(org.id)).toMatchObject([{ name: "codex", kind: "codex", config: { model: "y" } }]);
    expect((await s.getOrg("EX"))?.id).toBe(org.id);
  });

  it_("lets exactly one of two concurrent claims win", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, {
      title: "x",
      definition: { outcome: "o", acceptance: [], deliverableForm: "f" },
      initiative: "g/1",
      attachments: ATT,
      state: "Todo",
    });
    const results = await Promise.allSettled([s.claimTask(t.id, { agent: "codex" }), s.claimTask(t.id, { agent: "grok" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(["lease_held", "conflict"]).toContain(rejected.reason.code);
    expect((await s.getTask(t.id))!.runs).toHaveLength(1);
  });

});

describe("sqlite file", () => {
  it("keeps the ledger across close and reopen (migrations run once)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "swarm-board-sqlite-"));
    try {
      const path = join(dir, "board.db");
      const s1 = await openSqliteStore(path);
      const org = await s1.createOrg({ key: "EX", name: "Example" });
      await s1.createTask(org.id, { title: "x" });
      await s1.close();
      const s2 = await openSqliteStore(path);
      expect((await s2.getTask("EX-1"))?.title).toBe("x");
      expect((await s2.createTask(org.id, { title: "y" })).identifier).toBe("EX-2");
      await s2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
