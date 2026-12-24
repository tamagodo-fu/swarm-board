import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

describe("sb tasks", () => {
  it("lists the org's tasks as Linear-shaped issues with --json", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "reply to legal" });
    const r = await sb(["tasks", "list", "--json"]);
    expect(r.code).toBe(0);
    const tasks = r.json();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ identifier: "EX-1", title: "reply to legal", state: { name: "Triage", type: "triage" } });
  });

  it("prints one line per task without --json", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "reply to legal", project: "ops" });
    const r = await sb(["tasks", "list"]);
    expect(r.stdout).toBe("EX-1\tTriage\treply to legal\n");
  });

  it("gets one task by identifier", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "a" });
    await store.createTask(org.id, { title: "b" });
    const r = await sb(["tasks", "get", "EX-2", "--json"]);
    expect(r.json()).toMatchObject({ identifier: "EX-2", title: "b", priority: 0, labels: [] });
  });

  it("fails with the core error code when the task does not exist", async () => {
    const { sb } = await board();
    const r = await sb(["tasks", "get", "EX-9"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not_found/);
  });

  it("files a child under a parent given by identifier (--parent)", async () => {
    const { store, org, sb } = await board();
    const parent = await store.createTask(org.id, { title: "次の製品の形の設計" });
    const r = await sb(["tasks", "create", "--json", "--title", "競合 3 社の比較表", "--parent", parent.identifier]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ parentId: parent.id });
    expect((await store.getTask(parent.id))!.children).toEqual([r.json().id]);
  });

  it("sets the model of the task's next Claude Code pane as a line in its history (tasks model)", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "x" });
    expect((await sb(["tasks", "model", t.identifier, "opus"])).code).toBe(0);
    const last = (await store.listEvents(t.id)).at(-1)!;
    expect(last).toMatchObject({ type: "comment", body: "pane のモデル: opus", actor: { kind: "human" } });
    const r = await sb(["tasks", "model", t.identifier, "fable"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/sonnet or opus/);
  });

  it("takes fable for an explore task only (tasks model)", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "x", labels: ["kind=explore"] });
    expect((await sb(["tasks", "model", t.identifier, "fable"])).code).toBe(0);
    expect((await store.listEvents(t.id)).at(-1)!).toMatchObject({ body: "pane のモデル: fable" });
  });

  it("sets the effort of the task's next Claude Code pane the same way (tasks effort), refusing max", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "x" });
    expect((await sb(["tasks", "effort", t.identifier, "high"])).code).toBe(0);
    expect((await store.listEvents(t.id)).at(-1)).toMatchObject({ type: "comment", body: "pane の effort: high", actor: { kind: "human" } });
    const r = await sb(["tasks", "effort", t.identifier, "max"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/low, medium, high or xhigh/);
  });

  it("refuses a parent that does not exist", async () => {
    const { sb } = await board();
    const r = await sb(["tasks", "create", "--title", "x", "--parent", "EX-9"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not_found/);
  });

  it("creates a ready Todo task with a definition and an initiative", async () => {
    const { store, org, sb } = await board();
    await store.createInitiative(org.id, { name: "A" });
    const r = await sb([
      "tasks", "create", "--json",
      "--title", "reply to legal",
      "--state", "Todo",
      "--initiative", "IN-1",
      "--project", "ops",
      "--delegate", "codex",
      "--priority", "2",
      "--due", "2026-11-30",
      "--label", "legal", "--label", "slack",
      "--outcome", "a reply in the thread",
      "--acceptance", "names the owner", "--acceptance", "under 3 lines",
      "--form", "slack reply",
      "--description", "background",
      "--attachment", "https://example.com/t1",
      "--attachment", '{"url":"https://example.com/t2","title":"thread","quote":"please reply"}',
    ]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({
      identifier: "EX-1",
      state: { name: "Todo" },
      initiative: "IN-1",
      project: "ops",
      delegate: "codex",
      priority: 2,
      dueDate: "2026-11-30",
      labels: ["legal", "slack"],
      description: "background",
      definition: { outcome: "a reply in the thread", acceptance: ["names the owner", "under 3 lines"], deliverableForm: "slack reply" },
      attachments: [
        { url: "https://example.com/t1", title: "https://example.com/t1" },
        { url: "https://example.com/t2", title: "thread", quote: "please reply" },
      ],
    });
  });

  it("accepts a Todo task without an initiative (chores have none)", async () => {
    const { sb } = await board();
    const r = await sb(["tasks", "create", "--title", "x", "--state", "Todo", "--outcome", "o", "--acceptance", "a", "--form", "f", "--attachment", "https://x"]);
    expect(r.code).toBe(0);
  });

  it("filters the list by state, project and delegate", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "a", project: "ops", delegate: "codex" });
    await store.createTask(org.id, { title: "b", project: "web", delegate: "codex", state: "Backlog" });
    await store.createTask(org.id, { title: "c", project: "web", delegate: "grok", state: "Backlog" });
    const titles = async (argv: string[]) => (await sb(["tasks", "list", "--json", ...argv])).json().map((t: { title: string }) => t.title);
    expect(await titles(["--state", "Backlog"])).toEqual(["b", "c"]);
    expect(await titles(["--project", "web", "--delegate", "grok"])).toEqual(["c"]);
  });

  it("asks for --org when several orgs exist, and uses it", async () => {
    const { store, org, sb } = await board();
    const per = await store.createOrg({ key: "PER", name: "Personal" });
    await store.createTask(per.id, { title: "personal" });
    await store.createTask(org.id, { title: "work" });
    expect((await sb(["tasks", "list"])).code).toBe(1);
    const r = await sb(["tasks", "list", "--org", "PER", "--json"]);
    expect(r.json().map((t: { title: string }) => t.title)).toEqual(["personal"]);
  });
});
