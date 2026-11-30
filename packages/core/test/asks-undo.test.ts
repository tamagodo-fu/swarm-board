import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { ATT, backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const QUESTION = {
  header: "Owner",
  question: "Who owns legal?",
  options: [{ label: "Sato", description: "since 11/18" }, { label: "Suzuki" }],
};

async function working(s: Store) {
  const org = await s.createOrg({ key: "EX", name: "Example" });
  const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
  await s.claimTask(t.id, { agent: "claude-code" });
  return { org, t };
}

describe.each(backends)("asks ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("stores the agent's question verbatim and answers it by option without changing state", async () => {
    const s = await b.open();
    const { org, t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "question", payload: QUESTION });
    expect(ask.payload).toEqual(QUESTION);
    expect((await s.listOpenAsks(org.id)).map((a) => a.id)).toEqual([ask.id]);

    const after = await s.act(t.id, "go", { option: 1, comment: "confirmed in Slack" });
    expect(after.state.name).toBe("In Progress");
    expect(await s.getAsk(ask.id)).toMatchObject({
      status: "answered",
      answer: { option: 1, text: "Suzuki", comment: "confirmed in Slack" },
    });
    expect(await s.listOpenAsks(org.id)).toEqual([]);
  });

  it_("a permission settled in the pane closes once, without a grant, and the board's later answer is refused", async () => {
    const s = await b.open();
    const { org, t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { tool_name: "Bash" } });
    expect(await s.closeAskFromPane(ask.id, "allowed")).toBe(true);
    expect(await s.closeAskFromPane(ask.id, "denied")).toBe(false);
    expect(await s.getAsk(ask.id)).toMatchObject({ status: "allowed", answer: { allow: true, via: "pane" } });
    expect(await s.listOpenAsks(org.id)).toEqual([]);
    expect(await s.listGrants(t.id)).toEqual([]);
    await expect(s.act(t.id, "reject", { askId: ask.id })).rejects.toThrow();
  });

  it_("the board's answer stands when the pane's comes after it", async () => {
    const s = await b.open();
    const { t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { tool_name: "Bash" } });
    await s.act(t.id, "reject", { askId: ask.id });
    expect(await s.closeAskFromPane(ask.id, "allowed")).toBe(false);
    expect((await s.getAsk(ask.id))!.status).toBe("denied");
  });

  it_("answers a question with free text, and refuses an empty answer", async () => {
    const s = await b.open();
    const { t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "question", payload: QUESTION });
    await expect(s.act(t.id, "go")).rejects.toMatchObject({ code: "validation" });
    await expect(s.act(t.id, "go", { option: 7 })).rejects.toMatchObject({ code: "validation" });
    await s.act(t.id, "go", { comment: "ask Tanaka" });
    expect((await s.getAsk(ask.id))!.answer).toMatchObject({ text: "ask Tanaka" });
  });

  it_("reject denies a permission ask", async () => {
    const s = await b.open();
    const { t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { command: "git push --force" } });
    await s.act(t.id, "reject", { comment: "never force-push" });
    expect(await s.getAsk(ask.id)).toMatchObject({ status: "denied", answer: { allow: false, comment: "never force-push" } });
    expect(await s.checkGrant(t.id, "permission", { command: "git push --force" })).toEqual({ ok: false, reason: "no_grant" });
  });

  it_("asks can only be opened on In Progress tasks", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x" });
    await expect(s.openAsk(t.id, { agent: "grok", kind: "question", payload: QUESTION })).rejects.toMatchObject({
      code: "invalid_transition",
    });
  });
});

describe.each(backends)("undo ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("reverses the latest human action, logging an undo event", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT });
    await s.act(t.id, "go");
    const r = await s.undo(org.id);
    expect(r.undone.type).toBe("approved_definition");
    expect(r.task?.state.name).toBe("Triage");
    expect((await s.listEvents(t.id)).map((e) => e.type)).toEqual(["created", "approved_definition", "undo"]);
    await expect(s.undo(org.id)).rejects.toMatchObject({ code: "nothing_to_undo" });
  });

  it_("skips moves made by the system: z undoes your own last action, not the triage's Backlog move", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const mine = await s.createTask(org.id, { title: "mine", definition: DEF, initiative: "room/KR1-1", attachments: ATT });
    const low = await s.createTask(org.id, { title: "low" });
    await s.act(mine.id, "go");
    await s.move(low.id, "Backlog", { comment: "Low", actor: { kind: "system", name: "triage" } });

    const r = await s.undo(org.id);

    expect(r.undone.type).toBe("approved_definition");
    expect((await s.getTask(low.id))!.state.name).toBe("Backlog");
  });

  it_("a system 完了済み made undoable on purpose (auto close) is what z brings back", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "board deck", state: "Backlog" });

    await s.act(t.id, "done", { comment: "自動で完了: 資料が提出済み / 証拠: https://example.com/x", actor: { kind: "system", name: "auto-close" }, undoable: true });
    expect((await s.getTask(t.id))!.state.name).toBe("Done");

    const r = await s.undo(org.id);

    expect(r.undone.type).toBe("completed_by_human");
    expect((await s.getTask(t.id))!.state.name).toBe("Backlog");
  });

  it_("cancels a send during the landing window", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now, effectExecutor: true });
    const { org, t } = await working(s);
    await s.submitForReview(t.id, "claude-code", {
      output: { body: "hi" },
      effects: [{ kind: "slack.post", target: "C1", payload: { text: "hi" } }],
    });
    await s.act(t.id, "go");
    clock.advance(3000);
    await s.undo(org.id);
    clock.advance(10_000);
    expect(await s.dueEffects(org.id)).toEqual([]);
    const back = (await s.getTask(t.id))!;
    expect(back.state.name).toBe("In Review");
    expect(back.landing).toBe(false);
    expect(back.effects.map((e) => e.status)).toEqual(["proposed"]);
    expect(await s.listGrants(t.id)).toEqual([]);
  });

  it_("refuses once the send has started", async () => {
    const s = await b.open({ landingDelayMs: 0, effectExecutor: true });
    const { org, t } = await working(s);
    await s.submitForReview(t.id, "claude-code", { output: { body: "hi" }, effects: [{ kind: "slack.post", target: "C1", payload: {} }] });
    await s.act(t.id, "go");
    const [e] = await s.dueEffects(org.id);
    await s.beginEffect(e!.id);
    await expect(s.undo(org.id)).rejects.toMatchObject({ code: "cannot_undo" });
  });

  it_("refuses when the task moved on after the action", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT });
    await s.act(t.id, "go");
    await s.claimTask(t.id, { agent: "codex" });
    await expect(s.undo(org.id)).rejects.toMatchObject({ code: "cannot_undo" });
  });

  it_("restores an archived in-progress task with its lease", async () => {
    const s = await b.open();
    const { org, t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "question", payload: QUESTION });
    await s.act(t.id, "archive");
    expect((await s.getAsk(ask.id))!.status).toBe("canceled");
    const r = await s.undo(org.id);
    expect(r.task?.state.name).toBe("In Progress");
    expect(r.task?.lease?.agent).toBe("claude-code");
    expect(r.task?.canceledAt).toBeNull();
    expect((await s.getAsk(ask.id))!.status).toBe("open");
  });

  it_("done: marks a task already finished outside as Done, stops what is in flight, and undo puts it back", async () => {
    const s = await b.open();
    const { org, t } = await working(s);
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "question", payload: QUESTION });
    const done = await s.act(t.id, "done", { comment: "もう本人が回答済み" });
    expect(done.state.name).toBe("Done");
    expect(done.completedAt).not.toBeNull();
    expect(done.lease).toBeNull();
    expect((await s.getAsk(ask.id))!.status).toBe("canceled");
    expect((await s.listEvents(t.id)).some((e) => e.type === "completed_by_human" && e.body === "もう本人が回答済み")).toBe(true);
    const r = await s.undo(org.id);
    expect(r.task?.state.name).toBe("In Progress");
    expect((await s.getAsk(ask.id))!.status).toBe("open");
  });

  it_("done works from Triage too", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x" });
    expect((await s.act(t.id, "done")).state.name).toBe("Done");
    await expect(s.act(t.id, "done")).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it_("goes back up to 30 actions", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x" });
    for (let i = 0; i < 31; i++) await s.snooze(t.id);
    for (let i = 0; i < 30; i++) await s.undo(org.id);
    await expect(s.undo(org.id)).rejects.toMatchObject({ code: "nothing_to_undo" });
    expect((await s.getTask(t.id))!.putOffAt).not.toBeNull();
  });
});
