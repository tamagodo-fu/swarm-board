import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskEvent } from "@swarm-board/core";
import { DEF, SRC, makeApp } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(() => t.cleanup());

const history = async (id: string): Promise<TaskEvent[]> => (await t.call("GET", `/api/tasks/${id}`)).body.events;
const comments = async (id: string) => (await history(id)).filter((e) => e.type === "comment").map((e) => [e.actor.kind, e.body]);

async function triageTask() {
  const ex = (await t.store.getOrg("EX")) ?? (await t.store.createOrg({ key: "EX", name: "Example" }));
  return t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF });
}

describe("a comment written with any decision stays on the task", () => {
  it.each(["reject", "archive", "done"] as const)("%s with a comment leaves it as your comment, right after the state change", async (action) => {
    const a = await triageTask();

    await t.call("POST", `/api/tasks/${a.id}/act`, { action, comment: "  理由はこれ  " });

    const events = await history(a.id);
    expect(await comments(a.id)).toEqual([["human", "理由はこれ"]]);
    // the decision and its comment sit next to each other in the history
    const i = events.findIndex((e) => e.type === "comment");
    expect(events[i - 1]!.actor.kind).toBe("human");
    expect(events[i - 1]!.type).not.toBe("comment");
  });

  it("leaves nothing when the comment is empty", async () => {
    const a = await triageTask();
    const b = await triageTask();

    await t.call("POST", `/api/tasks/${a.id}/act`, { action: "reject", comment: "   " });
    await t.call("POST", `/api/tasks/${b.id}/act`, { action: "archive" });

    expect(await comments(a.id)).toEqual([]);
    expect(await comments(b.id)).toEqual([]);
  });

  it("later (後回し) keeps its comment", async () => {
    const a = await triageTask();

    const res = await t.call("POST", `/api/tasks/${a.id}/later`, { comment: "来週でよい" });

    expect(res.status).toBe(200);
    expect(await comments(a.id)).toEqual([["human", "来週でよい"]]);
    // the comment written with it does not count as taking the task up again
    expect((await t.store.getTask(a.id))!.putOffAt).not.toBeNull();
  });

  it("a board move to Backlog keeps its comment", async () => {
    const a = await triageTask();

    await t.call("POST", `/api/tasks/${a.id}/move`, { to: "Backlog", comment: "今は動かさない" });

    expect(await comments(a.id)).toEqual([["human", "今は動かさない"]]);
  });

  it("denying a permission with a comment keeps it", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, state: "Todo" });
    await t.store.claimTask(a.id, { agent: "claude-code" });
    await t.store.openAsk(a.id, { agent: "claude-code", kind: "permission", payload: { command: "rm x" } });

    await t.call("POST", `/api/tasks/${a.id}/act`, { action: "reject", comment: "消さないで" });

    expect(await comments(a.id)).toEqual([["human", "消さないで"]]);
  });

  it("a refused decision leaves no comment", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, state: "Todo" });

    const res = await t.call("POST", `/api/tasks/${a.id}/act`, { action: "reject", comment: "理由" });

    expect(res.status).toBe(409);
    expect(await comments(a.id)).toEqual([]);
  });

  it("undo (z) still takes back the decision, not the comment", async () => {
    const a = await triageTask();
    await t.call("POST", `/api/tasks/${a.id}/act`, { action: "archive", comment: "不要" });

    await t.call("POST", "/api/orgs/EX/undo");

    expect((await t.call("GET", `/api/tasks/${a.id}`)).body.task.state.name).toBe("Triage");
    expect(await comments(a.id)).toEqual([["human", "不要"]]);
  });
});
