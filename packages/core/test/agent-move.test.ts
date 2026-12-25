// An agent moves the task it works on by itself. Where the move would stand for the person's decision, it has to
// quote what the person said on the task.
import { describe, expect, it } from "vitest";
import type { StateName, Store, StoreOptions } from "../src/types.ts";
import { backends } from "./support/backends.ts";

const DEF = { outcome: "an updated list is shared", acceptance: ["matches the chart"], deliverableForm: "1 reply" };
const YOU = { kind: "human", name: "you" } as const;

describe.each(backends)("moves by the agent holding the task ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  async function working(opts: StoreOptions = {}) {
    const s = await b.open(opts);
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, state: "Todo" });
    const { run } = await s.claimTask(t.id, { agent: "codex", herdrPane: "p1" });
    return { s, id: t.id, orgId: org.id, run: run.id };
  }

  const move = (s: Store, id: string, to: StateName, run: string, extra: { said?: string; agent?: string; reason?: string } = {}) =>
    s.agentMove(id, to, { agent: extra.agent ?? "codex", reason: extra.reason ?? "waiting for a reply", said: extra.said, run: { runId: run } });

  it_("puts its task On Hold without asking, and says who and why in the history", async () => {
    const { s, id, run } = await working();
    await s.openAsk(id, { agent: "codex", kind: "question", payload: { question: "which?" }, runId: run });
    const t = await move(s, id, "Backlog", run);
    expect(t.state.name).toBe("Backlog");
    expect(t.lease).toBeNull();
    expect(t.asks.map((a) => a.status)).toEqual(["canceled"]);
    expect((await s.listEvents(id)).at(-1)).toMatchObject({
      type: "state_changed",
      actor: { kind: "agent", name: "codex" },
      body: "waiting for a reply",
      data: { from: "In Progress", to: "Backlog" },
    });
  });

  it.each(["Backlog", "Triage", "Todo", "In Review"] as const)("moves to %s without the person", async (to) => {
    if (b.skip) return;
    const { s, id, run } = await working();
    expect((await move(s, id, to, run)).state.name).toBe(to);
  });

  it_("takes its own move back: the same run holds the task again", async () => {
    const { s, id, run } = await working();
    await move(s, id, "Backlog", run);
    const t = await move(s, id, "In Progress", run);
    expect(t.state.name).toBe("In Progress");
    expect(t.lease).toMatchObject({ runId: run, agent: "codex" });
    expect(t.heldByHand).toBe(false);
    expect(t.runs.map((r) => r.status)).toEqual(["running"]);
  });

  it_("refuses a task another run or agent works on, and a blank reason", async () => {
    const { s, id, run } = await working();
    await expect(move(s, id, "Backlog", "another-run")).rejects.toMatchObject({ code: "lease_not_held" });
    await expect(move(s, id, "Backlog", run, { agent: "grok" })).rejects.toMatchObject({ code: "lease_not_held" });
    await expect(move(s, id, "Backlog", run, { reason: " " })).rejects.toMatchObject({ code: "validation" });
    await move(s, id, "Backlog", run);
    await expect(move(s, id, "Todo", "another-run")).rejects.toMatchObject({ code: "lease_not_held" });
  });

  it_("does not undo the person's move unless they said so", async () => {
    const { s, id, run } = await working();
    await s.move(id, "Backlog");
    await expect(move(s, id, "In Progress", run)).rejects.toMatchObject({ code: "lease_not_held" });
    await s.comment(id, "やっぱり続けて", YOU);
    expect((await move(s, id, "In Progress", run, { said: "続けて" })).state.name).toBe("In Progress");
  });

  it_("does not undo a move the person made after it let the task go", async () => {
    const { s, id, run } = await working();
    await s.submitForReview(id, "codex", { output: { body: "v1" } }, { runId: run });
    await s.move(id, "Backlog");
    await expect(move(s, id, "Todo", run)).rejects.toMatchObject({ code: "lease_not_held" });
  });

  it_("takes only words the person typed", async () => {
    const { s, id, run } = await working();
    await s.comment(id, "pane での発言\n続きをお願い", YOU);
    await expect(move(s, id, "Done", run, { said: "での発言" })).rejects.toMatchObject({ code: "validation" });
  });

  it_("moves to Done only on the person's words", async () => {
    const to = "Done" as const;
    if (b.skip) return;
    const { s, id, run } = await working();
    await expect(move(s, id, to, run)).rejects.toMatchObject({ code: "validation" });
    await s.comment(id, "これは完了にして", { kind: "agent", name: "codex" });
    await expect(move(s, id, to, run, { said: "完了にして" })).rejects.toMatchObject({ code: "validation" });
    await s.comment(id, "これは完了にして", YOU);
    await expect(move(s, id, to, run, { said: "アーカイブして" })).rejects.toMatchObject({ code: "validation" });
    await expect(move(s, id, to, run, { said: "完" })).rejects.toMatchObject({ code: "validation" });
    expect((await move(s, id, to, run, { said: "完了にして" })).state.name).toBe(to);
    expect((await s.listEvents(id)).at(-1)!.data).toMatchObject({ said: "完了にして" });
  });

  it_("keeps an unassigned task for the person's words when the org asks for that", async () => {
    const s = await b.open({ unassignedArchiveNeedsWords: (key) => key === "EX" });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "mine", state: "Backlog" });
    const archive = (said?: string) => s.agentMove(t.id, "Canceled", { agent: "codex", reason: "tidying up", said });
    await expect(archive()).rejects.toMatchObject({ code: "validation" });
    expect((await s.getTask(t.id))!.state.name).toBe("Backlog");
    // Words from before the person last moved the task were about something else.
    await s.comment(t.id, "これは片付けて", YOU);
    await s.move(t.id, "Triage");
    await s.move(t.id, "Backlog");
    await expect(archive("片付けて")).rejects.toMatchObject({ code: "validation" });
    await s.comment(t.id, "もう要らないから片付けて", YOU);
    expect((await archive("片付けて")).state.name).toBe("Canceled");
  });

  it_("still archives an assigned task without words when the org keeps unassigned ones", async () => {
    const { s, id, run } = await working({ unassignedArchiveNeedsWords: () => true });
    await move(s, id, "Backlog", run);
    expect((await move(s, id, "Canceled", run)).state.name).toBe("Canceled");
  });

  it_("archives a task nobody holds, without the person's words, but not one another run holds", async () => {
    const { s, id, orgId, run } = await working();
    const idle = await s.createTask(orgId, { title: "y", definition: DEF, state: "Triage" });
    const t = await move(s, idle.id, "Canceled", "other-run", { agent: "chief", reason: "filed by mistake" });
    expect(t.state.name).toBe("Canceled");
    expect((await s.listEvents(idle.id)).at(-1)).toMatchObject({ type: "archived", actor: { kind: "agent", name: "chief" } });
    await expect(move(s, id, "Canceled", "other-run", { agent: "chief" })).rejects.toMatchObject({ code: "lease_not_held" });
    expect((await move(s, id, "Canceled", run)).state.name).toBe("Canceled");
  });

  it_("takes the answer to its question as the person's words", async () => {
    const { s, id, run } = await working();
    const ask = await s.openAsk(id, { agent: "codex", kind: "question", payload: { question: "どうする?" }, runId: run });
    await s.act(id, "go", { askId: ask.id, comment: "もう閉じていいよ" });
    expect((await move(s, id, "Done", run, { said: "閉じていいよ" })).state.name).toBe("Done");
  });

  it_("takes a picked option only as a whole: the agent wrote its words", async () => {
    const { s, id, run } = await working();
    const ask = await s.openAsk(id, { agent: "codex", kind: "question", payload: { question: "どうする?", options: [{ label: "完了にしないで続ける" }] }, runId: run });
    await s.act(id, "go", { askId: ask.id, option: 0 });
    await expect(move(s, id, "Done", run, { said: "完了にし" })).rejects.toMatchObject({ code: "validation" });
    expect((await move(s, id, "Done", run, { said: "完了にしないで続ける" })).state.name).toBe("Done");
  });

  it_("does not reuse words from before the last submission", async () => {
    const { s, id, run } = await working();
    await s.comment(id, "終わったら完了にして", YOU);
    await s.submitForReview(id, "codex", { output: { body: "v1", send: "post v1" } }, { runId: run });
    await expect(move(s, id, "Done", run, { said: "完了にして" })).rejects.toMatchObject({ code: "validation" });
  });

  it_("closing a review on the person's words sends nothing", async () => {
    const { s, id, run } = await working();
    await s.submitForReview(id, "codex", { output: { body: "v1", send: "post v1" } }, { runId: run });
    await s.comment(id, "送らないで完了にして", YOU);
    const t = await move(s, id, "Done", run, { said: "完了にして" });
    expect(t.state.name).toBe("Done");
    expect(t.sendPermitted).toBeFalsy();
    expect((await s.listEvents(id)).some((e) => e.type === "comment" && e.body.includes("送っていません"))).toBe(true);
  });

  it_("leaving Draft is approving a definition: only on the person's words", async () => {
    const { s, id, run } = await working();
    await move(s, id, "Triage", run);
    await expect(move(s, id, "Todo", run)).rejects.toMatchObject({ code: "validation" });
    await s.comment(id, "この定義で進めて", YOU);
    expect((await move(s, id, "Todo", run, { said: "この定義で進めて" })).state.name).toBe("Todo");
  });
});
