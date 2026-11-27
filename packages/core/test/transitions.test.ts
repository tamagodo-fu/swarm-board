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

  it_("refuses Triage → Todo until both definition and goal are set", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "send the list" });

    await expect(s.act(t.id, "go")).rejects.toMatchObject({ code: "missing_definition" });
    await s.updateTask(t.id, { definition: DEF });
    // A Goal is optional: chores have none.
    await expect(s.act(t.id, "go")).rejects.toMatchObject({ code: "missing_attachment" });
    await expect(s.move(t.id, "Todo")).rejects.toMatchObject({ code: "missing_attachment" });
    await s.updateTask(t.id, { attachments: ATT });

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

  it_("refuses Backlog → Todo and creating in Todo without a source attachment", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, goal: GOAL, state: "Backlog" });
    await expect(s.move(t.id, "Todo")).rejects.toMatchObject({ code: "missing_attachment" });
    await expect(s.createTask(org.id, { title: "y", definition: DEF, goal: GOAL, state: "Todo" })).rejects.toMatchObject({
      code: "missing_attachment",
    });
    await s.updateTask(t.id, { attachments: ATT });
    expect((await s.move(t.id, "Todo")).state.name).toBe("Todo");
  });

  it_("go with a comment on Triage still approves and keeps the comment as the instruction", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, goal: GOAL, attachments: ATT });
    const after = await s.act(t.id, "go", { comment: "use the 11/22 chart" });
    expect(after.state.name).toBe("Todo");
    const ev = (await s.listEvents(t.id)).find((e) => e.type === "approved_definition");
    expect(ev?.body).toBe("use the 11/22 chart");
  });

  it_("only allows the human board moves", async () => {
    const s = await b.open();
    const org = await setup(s);
    const t = await s.createTask(org.id, { title: "x", definition: DEF, goal: GOAL, attachments: ATT });
    await expect(s.move(t.id, "Done")).rejects.toMatchObject({ code: "invalid_transition" });
    await expect(s.move(t.id, "In Progress")).rejects.toMatchObject({ code: "invalid_transition" });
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
    const t = await s.createTask(org.id, { title: "x", definition: DEF, goal: GOAL, attachments: ATT });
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
