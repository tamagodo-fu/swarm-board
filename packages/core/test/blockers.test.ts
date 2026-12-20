// Predecessors: a relation in any state that keeps the successor from starting, and an On Hold that ends when they do.
import { describe, expect, it } from "vitest";
import { backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

describe.each(backends)("predecessors ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  async function setup() {
    const clock = fakeClock("2026-11-22T10:00:00.000Z");
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const make = async (title: string) => (await s.createTask(org.id, { title, definition: DEF, state: "Todo" })).id;
    return { s, clock, orgId: org.id, a: await make("first"), c: await make("then") };
  }
  const claimable = async (s: Awaited<ReturnType<typeof setup>>["s"], orgId: string) => (await s.listClaimable(orgId)).map((t) => t.title);

  it_("holds the successor until the predecessor is Done, whatever its state", async () => {
    const { s, orgId, a, c } = await setup();
    const t = await s.block(c, a);
    expect(t.blockedBy).toEqual(["EX-1"]);
    expect(t.state.name).toBe("Todo");
    expect(await claimable(s, orgId)).toEqual(["first"]);
    await s.move(a, "Done");
    expect(await claimable(s, orgId)).toEqual(["then"]);
    expect((await s.unblock(c, a)).relations).toEqual([]);
  });

  it_("refuses a loop, a second same edge, and a finished predecessor", async () => {
    const { s, orgId, a, c } = await setup();
    const third = (await s.createTask(orgId, { title: "third", definition: DEF, state: "Todo" })).id;
    await s.block(c, a);
    await s.block(third, c);
    for (const [succ, pred] of [[a, third], [a, a], [c, a]] as const) await expect(s.block(succ, pred)).rejects.toMatchObject({ code: "validation" });
    await expect(s.addRelation(third, "blocks", a)).rejects.toMatchObject({ code: "validation" });
    await s.move(a, "Done");
    await expect(s.block(third, a)).rejects.toMatchObject({ code: "validation" });
  });

  it_("says on the successor that its predecessor was archived", async () => {
    const { s, a, c } = await setup();
    await s.block(c, a);
    await s.move(a, "Canceled");
    expect((await s.listEvents(c)).at(-1)).toMatchObject({ type: "comment", actor: { kind: "system" }, body: expect.stringContaining("EX-1") });
  });

  it_("lets the agent on the successor add one, and take off only its own unless the person says so", async () => {
    const { s, orgId, a, c } = await setup();
    const third = (await s.createTask(orgId, { title: "third", definition: DEF, state: "Todo" })).id;
    const run = (await s.claimTask(c, { agent: "codex" })).run.id;
    const by = (agent: string, said?: string) => ({ agent: { name: agent, run: { runId: run }, said } });
    await expect(s.block(c, a, by("grok"))).rejects.toMatchObject({ code: "lease_not_held" });
    await s.block(c, third);
    await s.block(c, a, by("codex"));
    expect((await s.unblock(c, a, by("codex"))).blockedBy).toEqual(["EX-3"]);
    await expect(s.unblock(c, third, by("codex"))).rejects.toMatchObject({ code: "validation" });
    await s.comment(c, "3 は待たなくていい");
    expect((await s.unblock(c, third, by("codex", "待たなくていい"))).blockedBy).toEqual([]);
  });

  it_("does not take words said before the person added the predecessor", async () => {
    const { s, a, c } = await setup();
    const run = (await s.claimTask(c, { agent: "codex" })).run.id;
    const by = { agent: { name: "codex", run: { runId: run }, said: "待たなくていい" } };
    await s.comment(c, "待たなくていい");
    await s.block(c, a);
    await expect(s.unblock(c, a, by)).rejects.toMatchObject({ code: "validation" });
    await s.comment(c, "やっぱり待たなくていい");
    expect((await s.unblock(c, a, by)).blockedBy).toEqual([]);
  });

  it_("does not let an agent that does not hold the task set a wait that is already over", async () => {
    const { s, orgId, a, c } = await setup();
    await s.block(c, a);
    await s.move(c, "Backlog");
    await s.move(a, "Done");
    await s.comment(c, "終わったら戻して");
    const o = { agent: "codex", reason: "asked", said: "終わったら戻して", resumeAfter: [] };
    await expect(s.agentMove(c, "Backlog", o)).rejects.toMatchObject({ code: "validation" });
    expect((await s.getTask(c))!.resumeAfter).toBe(false);
    expect(await s.resumeDue(orgId)).toEqual([]);
  });

  it_("drops the wait when the last unfinished predecessor is taken off", async () => {
    const { s, orgId, a, c } = await setup();
    const third = (await s.createTask(orgId, { title: "third", definition: DEF, state: "Todo" })).id;
    await s.move(c, "Backlog", { resumeAfter: [a, third] });
    await s.move(a, "Done");
    expect((await s.unblock(c, third)).resumeAfter).toBe(false);
    expect(await s.resumeDue(orgId)).toEqual([]);
  });

  it_("drops the wait too when the relation is removed by id", async () => {
    const { s, orgId, a, c } = await setup();
    const held = await s.move(c, "Backlog", { resumeAfter: [a] });
    await s.removeRelation(held.relations[0]!.id);
    expect((await s.getTask(c))!.resumeAfter).toBe(false);
    expect(await s.resumeDue(orgId)).toEqual([]);
  });

  it_("returns an On Hold made with a predecessor to Todo when it is Done", async () => {
    const { s, orgId, a, c } = await setup();
    const held = await s.move(c, "Backlog", { resumeAfter: [a] });
    expect(held).toMatchObject({ resumeAfter: true, blockedBy: ["EX-1"], state: { name: "Backlog" } });
    expect(await s.resumeDue(orgId)).toEqual([]);
    await s.move(a, "Done");
    const [t] = await s.resumeDue(orgId);
    expect(t).toMatchObject({ id: c, state: { name: "Todo" }, resumeAfter: false });
    expect((await s.listEvents(c)).at(-1)!.body).toContain("EX-1");
  });

  it_("with a day too, waits for both", async () => {
    const { s, clock, orgId, a, c } = await setup();
    await s.move(c, "Backlog", { resumeAfter: [a], resumeOn: "2026-11-25" });
    await s.move(a, "Done");
    expect(await s.resumeDue(orgId)).toEqual([]);
    clock.advance(3 * 24 * 3600_000);
    expect((await s.resumeDue(orgId)).map((t) => t.id)).toEqual([c]);
  });

  it_("lets the agent put its own task On Hold behind a predecessor, and drop the wait", async () => {
    const { s, orgId, a, c } = await setup();
    const run = (await s.claimTask(c, { agent: "codex" })).run.id;
    const hold = (resumeAfter: string[] | null) => s.agentMove(c, "Backlog", { agent: "codex", reason: "waits", run: { runId: run }, resumeAfter });
    expect(await hold([a])).toMatchObject({ resumeAfter: true, blockedBy: ["EX-1"], state: { name: "Backlog" } });
    expect(await hold(null)).toMatchObject({ resumeAfter: false, blockedBy: ["EX-1"] });
    await s.move(a, "Done");
    expect(await s.resumeDue(orgId)).toEqual([]);
  });
});

describe.each(backends)("undoing an On Hold behind a predecessor ($name)", (b) => {
  (b.skip ? it.skip : it)("takes the relation and the wait back", async () => {
    const s = await b.open({});
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const make = async (title: string) => (await s.createTask(org.id, { title, definition: DEF, state: "Todo" })).id;
    const [a, c] = [await make("first"), await make("then")];
    await s.move(c, "Backlog", { resumeAfter: [a] });
    const { task } = await s.undo(org.id);
    expect(task).toMatchObject({ state: { name: "Todo" }, resumeAfter: false, blockedBy: [] });
  });
});
