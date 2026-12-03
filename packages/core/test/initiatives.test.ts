import { describe, expect, it } from "vitest";
import { initiativesOf, progressOf, tasksIn } from "../src/initiatives.ts";
import { backends, fakeClock } from "./support/backends.ts";

const HUMAN = { kind: "human", name: "you" } as const;
const CHIEF_OF_STAFF = { kind: "agent", name: "chief-of-staff" } as const;

describe.each(backends)("initiatives ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;
  const setup = async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const org = await s.createOrg({ key: "EX", name: "Example" });
    return { s, org: org.id, clock };
  };

  it_("creates with Linear's fields and edits them; keys are IN-<n> per org", async () => {
    const { s, org } = await setup();
    const a = await s.createInitiative(org, { name: "Faster delivery" });
    const c = await s.createInitiative(org, {
      name: "Support",
      description: "answers",
      owner: "you",
      status: "Active",
      targetDate: "2027-03-31",
      parentKey: a.key,
      projects: ["legal-app", "example-hub"],
    });
    expect(a).toMatchObject({ key: "IN-1", status: "Planned", owner: null, health: null, latestUpdate: null, imported: false, projects: [] });
    expect(c).toMatchObject({ key: "IN-2", parentKey: "IN-1", projects: ["example-hub", "legal-app"], targetDate: "2027-03-31" });
    const edited = await s.updateInitiative(org, c.key, { name: "Support 2", owner: null, projects: ["legal-app"] });
    expect(edited).toMatchObject({ name: "Support 2", owner: null, projects: ["legal-app"], description: "answers" });
    expect((await s.listInitiatives(org)).map((i) => i.key)).toEqual(["IN-1", "IN-2"]);
    const other = await s.createOrg({ key: "PER", name: "Personal" });
    expect(await s.listInitiatives(other.id)).toEqual([]);
  });

  it_("refuses bad values, unknown parents and parent cycles", async () => {
    const { s, org } = await setup();
    const a = await s.createInitiative(org, { name: "A" });
    const c = await s.createInitiative(org, { name: "C", parentKey: a.key });
    await expect(s.createInitiative(org, { name: " " })).rejects.toMatchObject({ code: "validation" });
    await expect(s.createInitiative(org, { name: "x", status: "Doing" as "Active" })).rejects.toMatchObject({ code: "validation" });
    await expect(s.createInitiative(org, { name: "x", targetDate: "3/31" })).rejects.toMatchObject({ code: "validation" });
    await expect(s.createInitiative(org, { name: "x", parentKey: "IN-99" })).rejects.toMatchObject({ code: "not_found" });
    await expect(s.updateInitiative(org, a.key, { parentKey: c.key })).rejects.toMatchObject({ code: "validation" });
    await expect(s.updateInitiative(org, a.key, { parentKey: a.key })).rejects.toMatchObject({ code: "validation" });
  });

  it_("takes the latest posted update's health, and carries what changed since the one before", async () => {
    const { s, org, clock } = await setup();
    const a = await s.createInitiative(org, { name: "A", owner: "you", status: "Planned" });
    const first = await s.postInitiativeUpdate(org, a.key, { health: "onTrack", body: "started" }, HUMAN);
    expect(first.changes).toEqual([]);
    await s.updateInitiative(org, a.key, { status: "Active", targetDate: "2027-03-31" });
    clock.advance(60_000);
    const second = await s.postInitiativeUpdate(org, a.key, { health: "atRisk", body: "slipping" }, HUMAN);
    expect(second.changes).toEqual([
      { field: "status", from: "Planned", to: "Active" },
      { field: "targetDate", from: null, to: "2027-03-31" },
    ]);
    expect((await s.getInitiative(org, a.key))!).toMatchObject({ health: "atRisk", latestUpdate: { body: "slipping" } });
    expect((await s.listInitiativeUpdates(org, a.key)).map((u) => u.body)).toEqual(["slipping", "started"]);
    await expect(s.postInitiativeUpdate(org, a.key, { health: "fine" as "onTrack", body: "x" }, HUMAN)).rejects.toMatchObject({ code: "validation" });
    await expect(s.postInitiativeUpdate(org, a.key, { health: "onTrack", body: " " }, HUMAN)).rejects.toMatchObject({ code: "validation" });
  });

  it_("keeps every week's draft until the person approves, edits or rejects each one", async () => {
    const { s, org, clock } = await setup();
    const a = await s.createInitiative(org, { name: "A" });
    const week1 = await s.draftInitiativeUpdate(org, a.key, { health: "onTrack", body: "week 1" }, CHIEF_OF_STAFF);
    clock.advance(7 * 86400_000);
    const week2 = await s.draftInitiativeUpdate(org, a.key, { health: "atRisk", body: "week 2" }, CHIEF_OF_STAFF);
    expect((await s.listInitiativeDrafts(org)).map((d) => d.body)).toEqual(["week 1", "week 2"]);
    expect(await s.listInitiativeUpdates(org, a.key)).toEqual([]);
    expect((await s.getInitiative(org, a.key))!.health).toBeNull();

    clock.advance(60_000);
    const posted = await s.approveInitiativeDraft(week2.id, { health: "offTrack", body: "fixed by you" });
    expect(posted).toMatchObject({ state: "posted", health: "offTrack", body: "fixed by you", author: CHIEF_OF_STAFF, postedAt: clock.iso() });
    // approving an older week afterwards adds to the history without taking over the latest health
    await s.approveInitiativeDraft(week1.id);
    expect((await s.listInitiativeUpdates(org, a.key)).map((u) => u.body)).toEqual(["fixed by you", "week 1"]);
    expect((await s.getInitiative(org, a.key))!.health).toBe("offTrack");
    expect(await s.listInitiativeDrafts(org)).toEqual([]);

    const next = await s.draftInitiativeUpdate(org, a.key, { health: "onTrack", body: "nope" }, CHIEF_OF_STAFF);
    await s.rejectInitiativeDraft(next.id, " too vague ");
    expect(await s.getInitiativeUpdate(next.id)).toMatchObject({ state: "rejected", comment: "too vague" });
    expect(await s.getInitiativeUpdate(week2.id)).toMatchObject({ state: "posted", comment: null });
    expect(await s.getInitiativeUpdate("nope")).toBeNull();
    expect(await s.listInitiativeDrafts(org)).toEqual([]);
    expect((await s.listInitiativeUpdates(org, a.key)).map((u) => u.body)).toEqual(["fixed by you", "week 1"]);
    await expect(s.approveInitiativeDraft(next.id)).rejects.toMatchObject({ code: "invalid_transition" });

    const b2 = await s.createInitiative(org, { name: "B" });
    clock.advance(60_000);
    await s.postInitiativeUpdate(org, b2.key, { health: "onTrack", body: "of B" }, HUMAN);
    expect((await s.listInitiativeUpdates(org)).map((u) => [u.initiativeKey, u.body])).toEqual([
      [b2.key, "of B"],
      [a.key, "fixed by you"],
      [a.key, "week 1"],
    ]);
  });

  it_("imports by key, never deletes: a key gone from the source is only marked", async () => {
    const { s, org, clock } = await setup();
    const items = [
      { key: "team/O1", name: "O1" },
      { key: "team/KR1", name: "KR1", parentKey: "team/O1", targetDate: "2027-03-31", owner: "Example Owner", description: "d" },
    ];
    await s.importInitiatives(org, items);
    const t = await s.createTask(org, { title: "x", initiative: "team/KR1" });
    const seq = await s.latestSeq(org);
    await s.importInitiatives(org, items);
    expect(await s.latestSeq(org)).toBe(seq);

    clock.advance(60_000);
    await s.importInitiatives(org, [{ key: "team/O1", name: "O1 renamed" }]);
    const after = await s.listInitiatives(org);
    expect(after.find((i) => i.key === "team/KR1")).toMatchObject({ imported: true, status: null, health: null, missingSince: clock.iso(), parentKey: "team/O1" });
    expect(after.find((i) => i.key === "team/O1")).toMatchObject({ name: "O1 renamed", missingSince: null });
    expect((await s.getTask(t.id))!.initiative).toBe("team/KR1");

    await s.importInitiatives(org, items);
    expect((await s.getInitiative(org, "team/KR1"))!.missingSince).toBeNull();
  });

  it_("keeps imported ones read-only; their updates carry health without giving the initiative one", async () => {
    const { s, org } = await setup();
    await s.importInitiatives(org, [{ key: "team/KR1", name: "KR1" }]);
    await expect(s.updateInitiative(org, "team/KR1", { name: "x" })).rejects.toMatchObject({ code: "validation" });
    const d = await s.draftInitiativeUpdate(org, "team/KR1", { health: "atRisk", body: "from the board" }, CHIEF_OF_STAFF);
    await s.approveInitiativeDraft(d.id);
    expect((await s.getInitiative(org, "team/KR1"))!).toMatchObject({ status: null, health: null, latestUpdate: { health: "atRisk", body: "from the board" } });
  });

  it_("does not let an import take over one made here", async () => {
    const { s, org } = await setup();
    const own = await s.createInitiative(org, { name: "mine" });
    const r = await s.importInitiatives(org, [{ key: own.key, name: "theirs" }]);
    expect(r.skipped).toEqual([own.key]);
    expect((await s.getInitiative(org, own.key))!.name).toBe("mine");
  });

  it_("counts a task through its own initiative first, else through its project; a parent does not add up its children", async () => {
    const { s, org } = await setup();
    const top = await s.createInitiative(org, { name: "top" });
    const sub = await s.createInitiative(org, { name: "sub", parentKey: top.key, projects: ["legal-app"] });
    const other = await s.createInitiative(org, { name: "other" });
    const byProject = await s.createTask(org, { title: "by project", project: "legal-app" });
    const moved = await s.createTask(org, { title: "moved", project: "legal-app", initiative: other.key });
    const direct = await s.createTask(org, { title: "direct", initiative: top.key, state: "Todo" });
    await s.act(direct.id, "done");

    const all = await s.listInitiatives(org);
    const tasks = await s.listTasks(org);
    expect(initiativesOf(tasks.find((t) => t.id === moved.id)!, all).map((i) => i.key)).toEqual([other.key]);
    expect(tasksIn(top.key, all, tasks).map((t) => t.title)).toEqual(["direct"]);
    expect(progressOf(tasksIn(top.key, all, tasks))).toEqual({ done: 1, total: 1 });
    expect(tasksIn(sub.key, all, tasks).map((t) => t.title)).toEqual(["by project"]);
    expect((await s.listTasks(org, { initiative: sub.key })).map((t) => t.id)).toEqual([byProject.id]);

    await s.updateTask(moved.id, { initiative: null });
    expect((await s.listTasks(org, { initiative: sub.key })).map((t) => t.id)).toEqual([byProject.id, moved.id]);
  });
});
