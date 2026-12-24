import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { backends } from "./support/backends.ts";

const DEF = { outcome: "an updated list is shared", acceptance: ["matches the new org chart"], deliverableForm: "1 thread reply" };
const GOAL = "example-company/KR1-1";
const ATT = [{ url: "https://example.slack.com/archives/C001/p3", title: "thread", quote: "please share" }];

async function setup(s: Store) {
  const org = await s.createOrg({ key: "EX", name: "Example" });
  return org;
}

describe.each(backends)("state transitions ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("refuses a system's Triage → Todo until there is a definition", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "send the list" });

    await expect(s.act(t.id, "go", { actor: { kind: "system", name: "triage" } })).rejects.toMatchObject({ code: "missing_definition" });
    await s.updateTask(t.id, { definition: DEF });
    // An initiative and a source attachment are optional: the person's go is respected.
    const approved = await s.act(t.id, "go");
    expect(approved.state.name).toBe("Todo");
    const types = (await s.listEvents(t.id)).map((e) => e.type);
    expect(types).toContain("approved_definition");
  });

  it_("lets the person reopen a Done task to Todo (it was not finished after all)", async () => {
    const s = await b.open();
    const org = await setup(s);
    const done = await s.createTask(org.id, { title: "y", definition: DEF, attachments: ATT, state: "Todo" });
    await s.act(done.id, "done");

    const reopened = await s.move(done.id, "Todo", { comment: "まだ送っていない" });

    expect(reopened.state.name).toBe("Todo");
  });

  it_("moves Backlog → Todo and creates in Todo without a source attachment", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: GOAL, state: "Backlog" });
    expect((await s.move(t.id, "Todo")).state.name).toBe("Todo");
    expect((await s.createTask(org.id, { title: "y", definition: DEF, initiative: GOAL, state: "Todo" })).state.name).toBe("Todo");
  });

  it_("go with a comment on Triage sends the definition back to be redrafted with the comment, and does not start it", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: GOAL, attachments: ATT });
    const after = await s.act(t.id, "go", { comment: "is this a duplicate?" });
    expect(after.state.name).toBe("Triage");
    expect(after.drafting).toBe(true);
    const ev = (await s.listEvents(t.id)).find((e) => e.type === "feedback");
    expect(ev?.body).toBe("is this a duplicate?");
  });

  it_("go with a comment on a proposal task approves it: its definition is fixed, so nothing redrafts it", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, labels: ["rule-proposal"] });
    const after = await s.act(t.id, "go", { comment: "leave out number 2" });
    expect(after).toMatchObject({ state: { name: "Todo" }, drafting: false });
    expect((await s.listEvents(t.id)).map((e) => e.body)).toContain("leave out number 2");
  });

  it_("rejecting a proposal task discards it", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, labels: ["decisions-proposal"] });
    const after = await s.act(t.id, "reject", { comment: "not useful" });
    expect(after).toMatchObject({ state: { name: "Canceled" }, drafting: false });
  });

  it_("archives and restores, with the timestamps of each", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: GOAL, attachments: ATT });
    expect((await s.move(t.id, "Backlog")).state.name).toBe("Backlog");
    expect((await s.move(t.id, "Todo")).state.name).toBe("Todo");
    const canceled = await s.move(t.id, "Canceled");
    expect(canceled.state).toEqual({ name: "Canceled", type: "canceled" });
    expect(canceled.canceledAt).not.toBeNull();
    expect(canceled.archivedAt).not.toBeNull();
    const back = await s.move(t.id, "Triage");
    expect(back.state.name).toBe("Triage");
    expect(back.canceledAt).toBeNull();
  });

  it_("reject on Triage sends the definition back to the agent (drafting)", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: GOAL, attachments: ATT });
    expect(t.drafting).toBe(false);
    const r = await s.act(t.id, "reject", { comment: "wrong audience" });
    expect(r.state.name).toBe("Triage");
    expect(r.drafting).toBe(true);
    const redrafted = await s.updateTask(t.id, { definition: { ...DEF, outcome: "v2" } }, { kind: "agent", name: "codex" });
    expect(redrafted.drafting).toBe(false);
  });

  it_("archive works from any state and is a logical delete", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x" });
    const a = await s.act(t.id, "archive", { comment: "not needed" });
    expect(a.state.name).toBe("Canceled");
    expect((await s.listTasks(org.id)).map((x) => x.id)).not.toContain(t.id);
    expect((await s.listTasks(org.id, { includeCanceled: true })).map((x) => x.id)).toContain(t.id);
  });
});
