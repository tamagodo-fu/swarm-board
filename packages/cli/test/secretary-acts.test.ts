import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

/** A secretary call: the human's message of this call, and where the commands log what they wrote. */
function call(said: string) {
  const dir = mkdtempSync(join(tmpdir(), "sb-secretary-call-"));
  writeFileSync(join(dir, "said.txt"), said);
  const acts = () => {
    try {
      return readFileSync(join(dir, "acts.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { env: { SWARM_BOARD_SECRETARY_CALL: dir }, acts };
}

const ready = { title: "t", goal: "g/KR1", definition: DEF, attachments: ATT };

describe("sb secretary — what the human told the secretary in this message", () => {
  it("moves Done back to Todo as the human, marked as said through the secretary", async () => {
    const c = call("EX-1 はまだ終わってない、Todo に戻して");
    const { store, org, sb } = await board(c.env);
    const t = await store.importTask(org.id, { ...ready, externalId: "x:1", state: "Done" });

    const r = await sb(["secretary", "move", "EX-1", "Todo", "--said", "Todo に戻して", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json().state.name).toBe("Todo");
    const moved = (await store.listEvents(t.id)).find((e) => e.type === "state_changed")!;
    expect(moved.actor).toMatchObject({ kind: "human", name: "you" });
    expect(moved.body).toContain("秘書経由");
    expect(moved.body).toContain("Todo に戻して");
    expect(c.acts()).toEqual([expect.objectContaining({ command: "move", task: "EX-1", to: "Todo" })]);
  });

  it("moves off the usual route as the human said: a running task to In Progress → Backlog, and Backlog → In Progress", async () => {
    const c = call("EX-1 は一旦置いて、あとで作業中に戻して");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { title: "t", state: "Todo", definition: DEF });
    await store.claimTask(t.id, { agent: "codex" });

    const put = await sb(["secretary", "move", "EX-1", "Backlog", "--said", "一旦置いて", "--json"]);
    expect(put.code, put.stderr).toBe(0);
    expect(put.json()).toMatchObject({ state: { name: "Backlog" }, lease: null });

    const back = await sb(["secretary", "move", "EX-1", "In Progress", "--said", "作業中に戻して", "--json"]);
    expect(back.json()).toMatchObject({ state: { name: "In Progress" }, heldByHand: true });

    const now = await sb(["secretary", "now", "EX-1", "--said", "作業中に戻して"]);
    expect(now.code).toBe(1);
    expect(now.stderr).toMatch(/move it to Todo first/);
  });

  it("comments on a task in the human's name", async () => {
    const c = call("EX-1 に「出力はスプシに」と書いておいて");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { title: "t" });

    const r = await sb(["secretary", "comment", "EX-1", "--body", "出力はスプシに", "--said", "「出力はスプシに」と書いておいて"]);

    expect(r.code).toBe(0);
    const comment = (await store.listEvents(t.id)).filter((e) => e.type === "comment").at(-1)!;
    expect(comment.actor).toMatchObject({ kind: "human", name: "you" });
    expect(comment.body).toMatch(/^出力はスプシに\n\(秘書経由/);
    expect(c.acts()).toHaveLength(1);
  });

  it("changes the priority (a word or 0-4)", async () => {
    const c = call("EX-1 の優先度を High にして");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, { title: "t", priority: 3 });

    const r = await sb(["secretary", "priority", "EX-1", "high", "--said", "優先度を High にして", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json().priority).toBe(2);
  });

  it("「今すぐ進めて」 puts a Todo or sent-back task at the head of the runner's line: Urgent, marked now", async () => {
    const c = call("EX-1 何止めてんだよ進めろ");
    const { store, org, sb } = await board(c.env);
    const t = await store.createTask(org.id, { ...ready, state: "Todo", priority: 3 });
    await store.claimTask(t.id, { agent: "claude-code" });
    await store.submitForReview(t.id, "claude-code", { output: { body: "v1" } });
    await store.act(t.id, "reject", { comment: "repo を作って" }); // sent back: In Progress, no lease

    const r = await sb(["secretary", "now", "EX-1", "--said", "進めろ", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ priority: 1, labels: ["今すぐ"], state: { name: "In Progress" }, lease: null });
    expect(c.acts()).toEqual([expect.objectContaining({ command: "now", task: "EX-1" })]);
  });

  it("refuses 今すぐ for a task that is not waiting for the runner, and says why", async () => {
    const c = call("EX-1 進めて");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask((await store.getTask("EX-1"))!.id, { agent: "claude-code" });

    const r = await sb(["secretary", "now", "EX-1", "--said", "進めて"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/already running/);
    expect(c.acts()).toEqual([]);
  });

  it("writes nothing unless --said quotes the human's message of this call", async () => {
    const c = call("EX-1 どうなってる?");
    const { store, org, sb } = await board(c.env);
    await store.importTask(org.id, { ...ready, externalId: "x:1", state: "Done" });

    const r = await sb(["secretary", "move", "EX-1", "Todo", "--said", "Todo に戻して"]);

    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/not in the human's message/);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Done");
    expect(c.acts()).toEqual([]);
  });

  it("writes nothing outside a secretary call (no message of the human to act on)", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t" });

    const r = await sb(["secretary", "priority", "EX-1", "urgent", "--said", "急いで"]);

    expect(r.code).toBe(1);
    expect((await store.getTask("EX-1"))!.priority).toBe(0);
  });

  it("never makes the human's decisions: approving, going, sending back or archiving by a move are refused", async () => {
    const c = call("全部やっておいて");
    const { store, org, sb } = await board(c.env);
    await store.createTask(org.id, ready); // Triage → Todo is the definition's go
    const review = await store.createTask(org.id, { ...ready, state: "Todo" });
    await store.claimTask(review.id, { agent: "codex" });
    await store.submitForReview(review.id, "codex", { output: { body: "v1" } });

    for (const [task, to] of [["EX-1", "Todo"], ["EX-1", "Canceled"], ["EX-1", "Done"], ["EX-2", "Done"], ["EX-2", "In Progress"], ["EX-2", "Backlog"]] as const) {
      const r = await sb(["secretary", "move", task, to, "--said", "全部やっておいて", "--comment", "x"]);
      expect(r.code, `${task} → ${to}`).toBe(1);
      expect(r.stderr).toMatch(/the human's decision/);
    }
    expect((await store.getTask("EX-1"))!.state.name).toBe("Triage");
    expect((await store.getTask("EX-2"))!.state.name).toBe("In Review");
    expect(c.acts()).toEqual([]);
  });

  it("is refused where an agent runs", async () => {
    const c = call("EX-1 を急いで");
    const { store, org, sb } = await board({ ...c.env, SWARM_BOARD_AGENT: "codex" });
    await store.createTask(org.id, { title: "t" });
    const r = await sb(["secretary", "priority", "EX-1", "urgent", "--said", "急いで"]);
    expect(r.code).toBe(1);
  });
});
