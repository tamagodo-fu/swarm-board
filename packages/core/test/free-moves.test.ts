// The human may move a task from any state to any other. These are the moves off the usual route, and what
// they do so the ledger stays consistent. Agent and system moves keep their rules.
import { describe, expect, it } from "vitest";
import { STATE_NAMES } from "../src/states.ts";
import type { StateName, Store, Task } from "../src/types.ts";
import { backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "an updated list is shared", acceptance: ["matches the chart"], deliverableForm: "1 reply" };
const SYSTEM = { kind: "system", name: "triage" } as const;

describe.each(backends)("free moves by the human ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  async function board(opts?: Parameters<typeof b.open>[0]) {
    const s = await b.open(opts);
    const org = await s.createOrg({ key: "EX", name: "Example" });
    return { s, org };
  }

  /** A task put in `state` the way the board gets there. */
  async function taskIn(s: Store, orgId: string, state: StateName): Promise<Task> {
    const t = await s.createTask(orgId, { title: `in ${state}`, definition: DEF });
    if (state === "Triage") return t;
    if (state === "Backlog" || state === "Canceled" || state === "Done") return s.move(t.id, state);
    const todo = await s.move(t.id, "Todo");
    if (state === "Todo") return todo;
    await s.claimTask(t.id, { agent: "codex" });
    if (state === "In Review") await s.submitForReview(t.id, "codex", { output: { body: "v1" } });
    return (await s.getTask(t.id))!;
  }

  async function working(s: Store, orgId: string) {
    const t = await taskIn(s, orgId, "In Progress");
    const ask = await s.openAsk(t.id, { agent: "codex", kind: "question", payload: { question: "which?" } });
    return { t: (await s.getTask(t.id))!, ask };
  }

  it_("moves from every state to every other state", async () => {
    const { s, org } = await board();
    for (const from of STATE_NAMES) {
      for (const to of STATE_NAMES) {
        const t = await taskIn(s, org.id, from);
        const moved = await s.move(t.id, to);
        expect(moved.state.name, `${from} → ${to}`).toBe(to);
      }
    }
  });

  it_("still refuses a state that does not exist", async () => {
    const { s, org } = await board();
    const t = await s.createTask(org.id, { title: "x" });
    await expect(s.move(t.id, "Doing" as StateName)).rejects.toMatchObject({ code: "validation" });
  });

  it_("a move to the state it is already in changes nothing", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "In Progress");
    const events = (await s.listEvents(t.id)).length;
    const moved = await s.move(t.id, "In Progress");
    expect(moved.version).toBe(t.version);
    expect(moved.lease?.id).toBe(t.lease!.id);
    expect(await s.listEvents(t.id)).toHaveLength(events);
  });

  it_("takes a Triage task to Todo without a definition (go and move), and creates one there", async () => {
    const { s, org } = await board();
    const a = await s.createTask(org.id, { title: "a" });
    const c = await s.createTask(org.id, { title: "c" });
    expect((await s.act(a.id, "go")).state.name).toBe("Todo");
    expect((await s.move(c.id, "Todo")).state.name).toBe("Todo");
    const made = await s.createTask(org.id, { title: "d", state: "Todo" });
    expect(made.state.name).toBe("Todo");
    expect((await s.listClaimable(org.id)).map((t) => t.title).sort()).toEqual(["a", "c", "d"]);
  });

  it_("keeps the definition gate for agents and the system", async () => {
    const { s, org } = await board();
    const t = await s.createTask(org.id, { title: "a" });
    await expect(s.act(t.id, "go", { actor: SYSTEM })).rejects.toMatchObject({ code: "missing_definition" });
    await expect(s.createTask(org.id, { title: "b", state: "Todo" }, SYSTEM)).rejects.toMatchObject({ code: "missing_definition" });
    await expect(s.move(t.id, "Done", { actor: SYSTEM })).rejects.toMatchObject({ code: "invalid_transition" });
    await expect(s.move(t.id, "Todo", { actor: { kind: "agent", name: "codex" } })).rejects.toMatchObject({ code: "missing_definition" });
  });

  it.each(["Triage", "Backlog", "Todo", "In Review", "Done", "Canceled"] as const)(
    `${b.name}: leaving In Progress for %s takes the task from its agent`,
    async (to) => {
      if (b.skip) return;
      const { s, org } = await board();
      const { t, ask } = await working(s, org.id);

      const moved = await s.move(t.id, to, { comment: "no longer this way" });

      expect(moved.state.name).toBe(to);
      expect(moved.lease).toBeNull();
      expect(moved.runs[0]).toMatchObject({ status: "ended" });
      expect((await s.getAsk(ask.id))!.status).toBe("canceled");
      await expect(s.renewLease(t.id, "codex")).rejects.toMatchObject({ code: "lease_not_held" });
      const ev = (await s.listEvents(t.id)).findLast((e) => e.undoable)!;
      expect(ev.body).toBe("no longer this way");
      expect(ev.data).toMatchObject({ from: "In Progress" });
    },
  );

  it_("sends a Done task back with a comment: the agent takes it up again, and undo makes it Done again", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "Done");

    const moved = await s.move(t.id, "In Progress", { comment: "one more fix" });

    expect(moved).toMatchObject({ state: { name: "In Progress" }, heldByHand: false, completedAt: null });
    expect((await s.listClaimable(org.id)).map((c) => c.id)).toEqual([t.id]);
    const ev = (await s.listEvents(t.id)).findLast((e) => e.undoable)!;
    expect(ev).toMatchObject({ type: "feedback", body: "one more fix", data: { from: "Done", to: "In Progress" } });

    await s.undo(org.id);

    const back = (await s.getTask(t.id))!;
    expect(back).toMatchObject({ state: { name: "Done" }, completedAt: t.completedAt });
    expect(await s.listClaimable(org.id)).toEqual([]);
  });

  it_("holds a Done task moved to In Progress without a comment: no agent takes it", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "Done");

    const moved = await s.move(t.id, "In Progress");

    expect(moved).toMatchObject({ state: { name: "In Progress" }, heldByHand: true });
    expect(await s.listClaimable(org.id)).toEqual([]);
  });

  it_("records which run a move stopped, and undo gives the task back to it", async () => {
    const { s, org } = await board();
    const { t, ask } = await working(s, org.id);
    await s.move(t.id, "Backlog");
    const ev = (await s.listEvents(t.id)).findLast((e) => e.type === "stopped")!;
    expect(ev.data).toMatchObject({ from: "In Progress", to: "Backlog", agent: "codex", runId: t.lease!.runId });

    await s.undo(org.id);

    const back = (await s.getTask(t.id))!;
    expect(back.state.name).toBe("In Progress");
    expect(back.lease?.id).toBe(t.lease!.id);
    expect((await s.getAsk(ask.id))!.status).toBe("open");
  });

  it_("takes back a lease that lapsed too, so the old agent cannot revive it", async () => {
    const clock = fakeClock();
    const { s, org } = await board({ now: clock.now });
    const t = await taskIn(s, org.id, "In Progress");
    clock.advance(11 * 60_000);

    await s.move(t.id, "Backlog");

    await expect(s.renewLease(t.id, "codex")).rejects.toMatchObject({ code: "lease_not_held" });
    expect((await s.getTask(t.id))!.runs[0]!.status).toBe("ended");
    expect(await s.expireLeases(org.id)).toEqual([]);
  });

  it.each(["Triage", "Backlog", "Todo", "Done", "Canceled"] as const)(
    `${b.name}: In Progress placed by hand from %s is not handed to an agent, and stays`,
    async (from) => {
      if (b.skip) return;
      const clock = fakeClock();
      const { s, org } = await board({ now: clock.now });
      const t = await taskIn(s, org.id, from);

      const moved = await s.move(t.id, "In Progress");

      expect(moved.heldByHand).toBe(true);
      expect(moved.lease).toBeNull();
      expect(await s.listClaimable(org.id)).toEqual([]);
      clock.advance(60 * 60_000);
      expect(await s.expireLeases(org.id)).toEqual([]);
      expect((await s.getTask(t.id))!.state.name).toBe("In Progress");
    },
  );

  it_("a held task is the agent's again once it is moved to Todo, or claimed on purpose", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "Backlog");
    await s.move(t.id, "In Progress");
    const todo = await s.move(t.id, "Todo");
    expect(todo.heldByHand).toBe(false);
    expect((await s.listClaimable(org.id)).map((x) => x.id)).toEqual([t.id]);

    await s.move(t.id, "In Progress");
    const claimed = await s.claimTask(t.id, { agent: "codex" });
    expect(claimed.task.heldByHand).toBe(false);
  });

  it_("In Review → In Progress sends it back to the agent, with or without a comment", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "In Review");
    const moved = await s.move(t.id, "In Progress");
    expect(moved.heldByHand).toBe(false);
    expect((await s.listClaimable(org.id)).map((x) => x.id)).toEqual([t.id]);
  });

  it_("In Review by hand has no output to approve: go makes it Done, a comment sends it back", async () => {
    const { s, org } = await board();
    const a = await taskIn(s, org.id, "Backlog");
    const c = await taskIn(s, org.id, "Todo");
    await s.move(a.id, "In Review");
    await s.move(c.id, "In Review");
    const items = await s.inboxQueue(org.id);
    expect(items.map((i) => i.kind)).toEqual(["review", "review"]);
    expect(items[0]!.task.output).toBeNull();

    expect((await s.act(a.id, "go")).state.name).toBe("Done");
    expect(await s.listGrants(a.id)).toEqual([]);
    expect((await s.act(c.id, "go", { comment: "do it first" })).state.name).toBe("In Progress");
    expect((await s.listClaimable(org.id)).map((x) => x.id)).toEqual([c.id]);
  });

  it_("Done by hand closes everything still waiting, from any state", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "Canceled");
    const done = await s.move(t.id, "Done");
    expect(done.completedAt).not.toBeNull();
    expect(done.canceledAt).toBeNull();
    expect(done.archivedAt).toBeNull();

    const reopened = await s.move(t.id, "Backlog");
    expect(reopened.completedAt).toBeNull();
  });

  it_("restores an archived task to any state", async () => {
    const { s, org } = await board();
    const t = await taskIn(s, org.id, "Canceled");
    const back = await s.move(t.id, "Todo");
    expect(back.canceledAt).toBeNull();
    expect(back.archivedAt).toBeNull();
    expect((await s.listEvents(t.id)).at(-1)).toMatchObject({ type: "restored", data: { from: "Canceled", to: "Todo" } });
  });

  it_("a task put back in Triage without a definition is drafted again", async () => {
    const { s, org } = await board();
    const t = await s.createTask(org.id, { title: "x" });
    await s.move(t.id, "Todo");
    await s.updateTask(t.id, { definition: null });
    await s.updateTask(t.id, { title: "y" });
    const back = await s.move(t.id, "Triage");
    expect(back.drafting).toBe(true);
  });

  it_("moving a sending (landing) task away from review cancels the sends that have not started", async () => {
    const { s, org } = await board({ effectExecutor: true });
    const t = await taskIn(s, org.id, "Todo");
    await s.claimTask(t.id, { agent: "codex" });
    await s.submitForReview(t.id, "codex", { output: { body: "v1" }, effects: [{ kind: "slack.post", target: "C001/p3", payload: { text: "hi" } }] });
    await s.act(t.id, "go");

    expect((await s.move(t.id, "Done")).landing).toBe(true); // already approved and sending: nothing to change
    const moved = await s.move(t.id, "Backlog");

    expect(moved.state.name).toBe("Backlog");
    expect(moved.effects.map((e) => e.status)).toEqual(["canceled"]);
  });
});
