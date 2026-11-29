// A lease that lapsed and was taken over: the earlier run may no longer act on the task.
import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { ATT, backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const AGENT = "codex";
const ASK = { agent: AGENT, kind: "question" as const, payload: { question: "which?" } };

async function claimed(s: Store, pane?: string) {
  const org = await s.createOrg({ key: "EX", name: "Example" });
  const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
  const { run } = await s.claimTask(t.id, { agent: AGENT, herdrPane: pane });
  return { org, t, run };
}

describe.each(backends)("lease takeover ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  /** The first run lapses and a second run of the same kind of agent takes the task. */
  async function takenOver(opts: { reaped: boolean }) {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const first = await claimed(s, "p1");
    const ask = await s.openAsk(first.t.id, { ...ASK, runId: first.run.id });
    clock.advance(11 * 60_000);
    if (opts.reaped) await s.expireLeases(first.org.id);
    const next = await s.claimTask(first.t.id, { agent: AGENT, herdrPane: "p2" });
    return { s, clock, org: first.org, t: first.t, old: { runId: first.run.id, pane: "p1" }, ask, next };
  }

  it_("refuses the earlier run's submit, heartbeat, release and ask", async () => {
    const { s, t, old, next } = await takenOver({ reaped: true });
    const refused = { code: "lease_not_held" };
    await expect(s.submitForReview(t.id, AGENT, { output: { body: "old" } }, old)).rejects.toMatchObject(refused);
    await expect(s.renewLease(t.id, AGENT, undefined, old)).rejects.toMatchObject(refused);
    await expect(s.releaseLease(t.id, AGENT, "", old)).rejects.toMatchObject(refused);
    await expect(s.openAsk(t.id, { ...ASK, ...old })).rejects.toMatchObject(refused);

    const after = (await s.getTask(t.id))!;
    expect(after.state.name).toBe("In Progress");
    expect(after.lease?.runId).toBe(next.run.id);
    expect(after.output).toBeNull();
    expect(after.asks.filter((a) => a.status === "open")).toEqual([]);
  });

  it_("lets the run that holds the lease act", async () => {
    const { s, t, next } = await takenOver({ reaped: true });
    const mine = { runId: next.run.id };
    await s.renewLease(t.id, AGENT, undefined, mine);
    expect((await s.openAsk(t.id, { ...ASK, ...mine })).runId).toBe(next.run.id);
    expect((await s.submitForReview(t.id, AGENT, { output: { body: "new" } }, mine)).state.name).toBe("In Review");
  });

  it_("takes a session that claimed again from the same pane as the new run", async () => {
    const { s, t, next } = await takenOver({ reaped: true });
    // the session still carries the run id it was started with
    const session = { runId: "the-run-it-started-with", pane: "p2" };
    expect((await s.openAsk(t.id, { ...ASK, ...session })).runId).toBe(next.run.id);
    expect((await s.submitForReview(t.id, AGENT, { output: { body: "new" } }, session)).state.name).toBe("In Review");
  });

  it_("expiring after a takeover that came first leaves the task with the new run", async () => {
    const { s, org, t, old, next } = await takenOver({ reaped: false });
    await s.expireLeases(org.id);
    const after = (await s.getTask(t.id))!;
    expect(after.state.name).toBe("In Progress");
    expect(after.lease?.runId).toBe(next.run.id);
    expect(after.runs.find((r) => r.id === old.runId)?.status).toBe("expired");
  });

  it.each([true, false])("cancels the lapsed run's open question (expired before the takeover: %s)", async (reaped) => {
    if (b.skip) return;
    const { s, org, ask } = await takenOver({ reaped });
    expect((await s.getAsk(ask.id))!.status).toBe("canceled");
    expect(await s.nextInboxItem(org.id)).toBeNull();
  });

  it_("a released lease takes its open question with it", async () => {
    const s = await b.open();
    const { t, run } = await claimed(s);
    const ask = await s.openAsk(t.id, { ...ASK, runId: run.id });
    await s.releaseLease(t.id, AGENT, "launch_failed");
    expect((await s.getAsk(ask.id))!.status).toBe("canceled");
  });

  it_("an agent cannot ask on a task another agent holds", async () => {
    const s = await b.open();
    const { t } = await claimed(s);
    await expect(s.openAsk(t.id, { ...ASK, agent: "grok" })).rejects.toMatchObject({ code: "lease_not_held" });
  });
});

describe.each(backends)("undo across actions that do not move the task's version by one ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;
  const later = "2026-12-01T00:00:00.000Z";

  it_("undoes an answer, then the snooze before it", async () => {
    const s = await b.open();
    const { org, t, run } = await claimed(s);
    const ask = await s.openAsk(t.id, { ...ASK, runId: run.id });
    await s.snooze(t.id, later);
    await s.act(t.id, "go", { comment: "first" });

    await s.undo(org.id);
    expect((await s.getAsk(ask.id))!.status).toBe("open");
    await s.undo(org.id);
    expect((await s.getTask(t.id))!.snoozedUntilAt).toBeNull();
  });

  it_("undoes a snooze that moved the task to Backlog, then the snooze before it", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x" });
    await s.snooze(t.id, later);
    await s.snooze(t.id, later);

    await s.undo(org.id);
    expect((await s.getTask(t.id))!.state.name).toBe("Triage");
    await s.undo(org.id);
    expect((await s.getTask(t.id))!.snoozedUntilAt).toBeNull();
  });

  it_("still refuses when something else changed the task", async () => {
    const s = await b.open();
    const { org, t, run } = await claimed(s);
    await s.openAsk(t.id, { ...ASK, runId: run.id });
    await s.snooze(t.id, later);
    await s.act(t.id, "go", { comment: "first" });
    await s.undo(org.id);
    await s.updateTask(t.id, { title: "changed" });
    await expect(s.undo(org.id)).rejects.toMatchObject({ code: "cannot_undo" });
  });
});
