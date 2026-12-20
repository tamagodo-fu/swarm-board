// On Hold with the day it goes back to Todo: set by the person or the agent on the task, moved back on that day.
import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

describe.each(backends)("On Hold until a day ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  async function setup() {
    const clock = fakeClock("2026-11-22T10:00:00.000Z");
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, state: "Todo" });
    return { s, clock, orgId: org.id, id: t.id };
  }
  const working = async (s: Store, id: string) => (await s.claimTask(id, { agent: "codex", herdrPane: "p1" })).run.id;
  const hold = (s: Store, id: string, runId: string, resumeOn?: string | null, said?: string) =>
    s.agentMove(id, "Backlog", { agent: "codex", reason: "not yet", run: { runId }, resumeOn, said });
  const DAY = 24 * 3600_000;

  it_("lets the person put a task On Hold with a day, change it and clear it", async () => {
    const { s, id } = await setup();
    expect((await s.move(id, "Backlog", { resumeOn: "2026-11-27" })).resumeOn).toBe("2026-11-27");
    expect((await s.move(id, "Backlog", { resumeOn: "2026-12-01" })).resumeOn).toBe("2026-12-01");
    expect((await s.move(id, "Backlog")).resumeOn).toBe("2026-12-01");
    const cleared = await s.move(id, "Backlog", { resumeOn: null });
    expect(cleared).toMatchObject({ resumeOn: null, state: { name: "Backlog" } });
    const bodies = (await s.listEvents(id)).map((e) => e.body).join("\n");
    expect(bodies).toContain("2026-12-01");
  });

  it_("lets the agent holding the task do the same", async () => {
    const { s, id } = await setup();
    const run = await working(s, id);
    expect(await hold(s, id, run, "2026-11-27")).toMatchObject({ resumeOn: "2026-11-27", state: { name: "Backlog" }, lease: null });
    expect((await hold(s, id, run, "2026-11-30")).resumeOn).toBe("2026-11-30");
    expect((await hold(s, id, run)).resumeOn).toBe("2026-11-30");
    expect((await hold(s, id, run, null)).resumeOn).toBeNull();
    await expect(s.agentMove(id, "Backlog", { agent: "grok", reason: "r", resumeOn: "2026-12-01" })).rejects.toMatchObject({ code: "lease_not_held" });
  });

  it_("lets an agent set the day of an On Hold task nobody holds only on the person's words", async () => {
    const { s, id } = await setup();
    await s.move(id, "Backlog");
    const other = (resumeOn: string | undefined, said?: string, to: "Backlog" | "Todo" = "Backlog") =>
      s.agentMove(id, to, { agent: "grok", reason: "asked", run: { runId: "elsewhere" }, resumeOn, said });

    await expect(other("2026-12-01")).rejects.toMatchObject({ code: "lease_not_held" });
    await expect(other("2026-12-01", "12月まで待って")).rejects.toMatchObject({ code: "validation" });
    await s.comment(id, "12月まで待って");
    await expect(other(undefined, "12月まで待って", "Todo")).rejects.toMatchObject({ code: "lease_not_held" });
    await expect(other(undefined, "12月まで待って")).rejects.toMatchObject({ code: "lease_not_held" });

    expect(await other("2026-12-01", "12月まで待って")).toMatchObject({ resumeOn: "2026-12-01", state: { name: "Backlog" }, lease: null });
    expect((await s.listEvents(id)).at(-1)).toMatchObject({ actor: { kind: "agent", name: "grok" }, data: { resumeOn: "2026-12-01", said: "12月まで待って" } });
  });

  it_("does not take that agent's quote of words older than the person's last move or day, nor a day that is today", async () => {
    const { s, id } = await setup();
    const other = (resumeOn: string | null, said: string) => s.agentMove(id, "Backlog", { agent: "grok", reason: "asked", resumeOn, said });
    await s.move(id, "Backlog");
    await s.comment(id, "12月まで待って");
    await s.move(id, "Backlog", { resumeOn: "2027-01-10" });
    await expect(other("2026-12-01", "12月まで待って")).rejects.toMatchObject({ code: "validation" });
    await expect(other(null, "12月まで待って")).rejects.toMatchObject({ code: "validation" });
    await s.comment(id, "やっぱり12月で");
    await expect(other("2026-11-22", "やっぱり12月で")).rejects.toMatchObject({ code: "validation" });
    expect((await other("2026-12-01", "やっぱり12月で")).resumeOn).toBe("2026-12-01");
  });

  it_("refuses a day that is past or not a date, and a day on a move elsewhere", async () => {
    const { s, id } = await setup();
    for (const bad of ["2026-11-21", "2026-02-30", "next week", ""]) {
      await expect(s.move(id, "Backlog", { resumeOn: bad })).rejects.toMatchObject({ code: "validation" });
    }
    await expect(s.move(id, "Todo", { resumeOn: "2026-12-01" })).rejects.toMatchObject({ code: "validation" });
    expect((await s.getTask(id))!.state.name).toBe("Todo");
  });

  it_("stays On Hold before the day, goes back to Todo on it and says why", async () => {
    const { s, clock, orgId, id } = await setup();
    await s.snooze(id);
    await s.move(id, "Backlog", { resumeOn: "2026-11-25" });
    clock.advance(2 * DAY);
    expect(await s.resumeDue(orgId)).toEqual([]);
    expect((await s.getTask(id))!.state.name).toBe("Backlog");
    clock.advance(DAY);
    const [t] = await s.resumeDue(orgId);
    expect(t).toMatchObject({ id, state: { name: "Todo" }, resumeOn: null, putOffAt: null });
    expect((await s.listEvents(id)).at(-1)).toMatchObject({ type: "state_changed", actor: { kind: "system" }, data: { from: "Backlog", to: "Todo" } });
    expect((await s.listEvents(id)).at(-1)!.body).toContain("2026-11-25");
    expect(await s.resumeDue(orgId)).toEqual([]);
  });

  it_("goes back late when nothing ran on the day", async () => {
    const { s, clock, orgId, id } = await setup();
    await s.move(id, "Backlog", { resumeOn: "2026-11-25" });
    clock.advance(30 * DAY);
    expect((await s.resumeDue(orgId)).map((t) => t.id)).toEqual([id]);
  });

  it_("leaves an On Hold without a day, and another org's, where they are", async () => {
    const { s, clock, orgId, id } = await setup();
    await s.move(id, "Backlog");
    const other = await s.createOrg({ key: "PER", name: "Personal" });
    const theirs = await s.createTask(other.id, { title: "y", state: "Backlog" });
    await s.move(theirs.id, "Backlog", { resumeOn: "2026-11-23" });
    clock.advance(30 * DAY);
    expect(await s.resumeDue(orgId)).toEqual([]);
    expect((await s.getTask(id))!.state.name).toBe("Backlog");
    expect((await s.getTask(theirs.id))!.state.name).toBe("Backlog");
  });

  it_("forgets the day once the task leaves On Hold, and undo brings it back", async () => {
    const { s, orgId, id } = await setup();
    await s.move(id, "Backlog", { resumeOn: "2026-11-27" });
    expect((await s.move(id, "Todo")).resumeOn).toBeNull();
    await s.undo(orgId);
    expect(await s.getTask(id)).toMatchObject({ resumeOn: "2026-11-27", state: { name: "Backlog" } });
  });
});
