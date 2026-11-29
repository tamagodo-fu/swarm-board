import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { ATT, backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const GOAL = "room/KR1-1";

async function todo(s: Store, orgId: string, title = "x", project = "example-hub") {
  return s.createTask(orgId, { title, definition: DEF, initiative: GOAL, attachments: ATT, project, state: "Todo" });
}

describe.each(backends)("leases and dependencies ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("claims a Todo task with a 10-minute lease and a run, exclusively", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await todo(s, org.id);

    const r = await s.claimTask(t.id, { agent: "codex", herdrWorkspace: "ws1", herdrPane: "p3" });
    expect(r.task.state.name).toBe("In Progress");
    expect(r.task.startedAt).toBe(clock.iso());
    expect(r.lease.expiresAt).toBe(new Date(clock.now().getTime() + 10 * 60_000).toISOString());
    expect(r.run).toMatchObject({ agent: "codex", herdrWorkspace: "ws1", herdrPane: "p3", status: "running" });
    expect(r.task.lease?.id).toBe(r.lease.id);

    await expect(s.claimTask(t.id, { agent: "grok" })).rejects.toMatchObject({ code: "lease_held" });
    expect((await s.listClaimable(org.id)).map((x) => x.id)).not.toContain(t.id);
  });

  it_("renews while working; an expired lease returns the task to Todo", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await todo(s, org.id);
    await s.claimTask(t.id, { agent: "codex" });

    clock.advance(9 * 60_000);
    const renewed = await s.renewLease(t.id, "codex");
    expect(renewed.expiresAt).toBe(new Date(clock.now().getTime() + 10 * 60_000).toISOString());
    await expect(s.renewLease(t.id, "grok")).rejects.toMatchObject({ code: "lease_not_held" });

    clock.advance(9 * 60_000);
    expect(await s.expireLeases(org.id)).toEqual([]);

    clock.advance(2 * 60_000);
    const expired = await s.expireLeases(org.id);
    expect(expired.map((x) => x.id)).toEqual([t.id]);
    const back = (await s.getTask(t.id))!;
    expect(back.state.name).toBe("Todo");
    expect(back.lease).toBeNull();
    expect(back.runs[0]?.status).toBe("expired");
    await expect(s.renewLease(t.id, "codex")).rejects.toMatchObject({ code: "lease_not_held" });

    const again = await s.claimTask(t.id, { agent: "grok" });
    expect(again.task.runs).toHaveLength(2);
  });

  it_("renews a lease past its expiry that has not been expired yet (the runner was away)", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await todo(s, org.id);
    const { lease } = await s.claimTask(t.id, { agent: "codex" });

    clock.advance(30 * 60_000);
    await expect(s.renewLease(t.id, "grok")).rejects.toMatchObject({ code: "lease_not_held" });
    const renewed = await s.renewLease(t.id, "codex");
    expect(renewed).toMatchObject({ id: lease.id, expiresAt: new Date(clock.now().getTime() + 10 * 60_000).toISOString() });
    expect(await s.expireLeases(org.id)).toEqual([]);
    expect((await s.getTask(t.id))!.lease?.id).toBe(lease.id);
  });

  it_("release gives the task back to Todo", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await todo(s, org.id);
    await s.claimTask(t.id, { agent: "codex" });
    const back = await s.releaseLease(t.id, "codex", "need a human");
    expect(back.state.name).toBe("Todo");
    expect(back.lease).toBeNull();
  });

  it_("only Todo tasks can be claimed", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "triage" });
    await expect(s.claimTask(t.id, { agent: "codex" })).rejects.toMatchObject({ code: "invalid_transition" });
  });

  it_("a task blocked by open tasks waits until every blocker is Done or Canceled", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const a = await todo(s, org.id, "a");
    const c = await todo(s, org.id, "c");
    const t = await todo(s, org.id, "t");
    await s.addRelation(a.id, "blocks", t.id);
    await s.addRelation(c.id, "blocks", t.id);

    const blocked = (await s.getTask(t.id))!;
    expect(blocked.blockedBy).toEqual([a.identifier, c.identifier]);
    expect(blocked.relations.filter((r) => r.direction === "incoming").map((r) => r.identifier)).toEqual([a.identifier, c.identifier]);
    await expect(s.claimTask(t.id, { agent: "codex" })).rejects.toMatchObject({ code: "blocked" });
    expect((await s.listClaimable(org.id)).map((x) => x.title)).toEqual(["a", "c"]);

    await s.act(c.id, "archive");
    expect((await s.getTask(t.id))!.blockedBy).toEqual([a.identifier]);

    await s.claimTask(a.id, { agent: "codex" });
    await s.submitForReview(a.id, "codex", { output: { body: "result" } });
    await s.act(a.id, "go");
    expect((await s.getTask(a.id))!.state.name).toBe("Done");

    expect((await s.getTask(t.id))!.blockedBy).toEqual([]);
    expect((await s.listEvents(t.id)).map((e) => e.type)).toContain("dependency_resolved");
    expect((await s.listClaimable(org.id)).map((x) => x.title)).toEqual(["t"]);
  });

  it_("claiming hands over the project's handoffs and logs them in the history", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await s.addHandoff(org.id, { project: "example-hub", text: "When adding permissions, add to the project group." });
    await s.addHandoff(org.id, { project: "other-repo", text: "unrelated" });
    const t = await todo(s, org.id);
    const r = await s.claimTask(t.id, { agent: "claude-code" });
    expect(r.handoffs.map((h) => h.text)).toEqual(["When adding permissions, add to the project group."]);
    const ev = (await s.listEvents(t.id)).find((e) => e.type === "handoffs_attached");
    expect(ev?.data.handoffIds).toEqual([r.handoffs[0]!.id]);
  });

  it_("submit moves In Progress → In Review and releases the lease", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await todo(s, org.id);
    const { run } = await s.claimTask(t.id, { agent: "codex" });
    await s.updateRun(run.id, { sessionId: "sess-1" });
    const r = await s.submitForReview(t.id, "codex", { output: { body: "draft" }, premises: ["3 people"] });
    expect(r.state.name).toBe("In Review");
    expect(r.lease).toBeNull();
    expect(r.output).toEqual({ body: "draft" });
    expect(r.premises).toEqual(["3 people"]);
    expect(r.runs[0]).toMatchObject({ status: "ended", sessionId: "sess-1" });
    await expect(s.submitForReview(t.id, "codex", {})).rejects.toMatchObject({ code: "lease_not_held" });
  });
});
