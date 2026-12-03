import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEF, SRC, makeApp } from "./support.ts";

const CHIEF_OF_STAFF = { kind: "agent", name: "chief-of-staff" } as const;

let t: Awaited<ReturnType<typeof makeApp>>;
let orgId: string;
beforeEach(async () => {
  t = await makeApp();
  orgId = (await t.store.createOrg({ key: "EX", name: "Example" })).id;
});
afterEach(() => t.cleanup());

describe("initiatives", () => {
  it("creates, lists and changes an initiative, nested under a parent", async () => {
    const top = await t.call("POST", "/api/orgs/EX/initiatives", { name: "Top" });
    expect(top.status).toBe(201);
    const child = await t.call("POST", "/api/orgs/EX/initiatives", { name: "Child", owner: "you", targetDate: "2027-03-31", projects: ["hub"] });

    const moved = await t.call("PATCH", `/api/orgs/EX/initiatives/${child.body.key}`, { parentKey: top.body.key, status: "Active" });
    expect(moved.body).toMatchObject({ parentKey: top.body.key, status: "Active", owner: "you", projects: ["hub"] });
    expect((await t.call("PATCH", `/api/orgs/EX/initiatives/${top.body.key}`, { parentKey: child.body.key })).status).toBe(400);
    expect((await t.call("PATCH", `/api/orgs/EX/initiatives/${child.body.key}`, { parentKey: null })).body.parentKey).toBeNull();
    expect((await t.call("GET", "/api/orgs/EX/initiatives")).body.map((i: { name: string }) => i.name)).toEqual(["Top", "Child"]);
  });

  it("serves one with its posted updates, takes an imported key with a slash, and keeps imported ones read-only", async () => {
    await t.store.importInitiatives(orgId, [{ key: "team/KR1", name: "KR1" }]);
    const posted = await t.call("POST", "/api/orgs/EX/initiatives/team%2FKR1/updates", { health: "atRisk", body: "board view" });
    expect(posted.status).toBe(201);

    const res = await t.call("GET", "/api/orgs/EX/initiatives/team%2FKR1");
    expect(res.body.initiative).toMatchObject({ key: "team/KR1", imported: true, health: null });
    expect(res.body.updates.map((u: { body: string }) => u.body)).toEqual(["board view"]);
    expect((await t.call("PATCH", "/api/orgs/EX/initiatives/team%2FKR1", { name: "x" })).status).toBe(400);
    expect((await t.call("GET", "/api/orgs/EX/initiatives/nope")).status).toBe(404);
  });

  it("refuses values of the wrong kind", async () => {
    expect((await t.call("POST", "/api/orgs/EX/initiatives", {})).status).toBe(400);
    expect((await t.call("POST", "/api/orgs/EX/initiatives", { name: "x", projects: "hub" })).status).toBe(400);
    expect((await t.call("POST", "/api/orgs/EX/initiatives", { name: "x", status: "Doing" })).status).toBe(400);
    const a = await t.call("POST", "/api/orgs/EX/initiatives", { name: "x" });
    expect((await t.call("POST", `/api/orgs/EX/initiatives/${a.body.key}/updates`, { health: "great", body: "b" })).status).toBe(400);
  });

  it("lists the drafts, approves one with corrections, rejects another, and counts a week of drafts as one thing waiting", async () => {
    const a = await t.store.createInitiative(orgId, { name: "A" });
    const b = await t.store.createInitiative(orgId, { name: "B" });
    const d1 = await t.store.draftInitiativeUpdate(orgId, a.key, { health: "onTrack", body: "a" }, CHIEF_OF_STAFF);
    const d2 = await t.store.draftInitiativeUpdate(orgId, b.key, { health: "onTrack", body: "b" }, CHIEF_OF_STAFF);
    expect((await t.call("GET", "/api/orgs/EX/initiative-drafts")).body).toHaveLength(2);
    expect((await t.call("GET", "/api/orgs")).body[0].waiting).toBe(1);

    const approved = await t.call("POST", `/api/initiative-drafts/${d1.id}/approve`, { health: "atRisk" });
    expect(approved.body).toMatchObject({ state: "posted", health: "atRisk", body: "a" });
    expect((await t.call("POST", `/api/initiative-drafts/${d2.id}/reject`, { comment: "数字が無い" })).body.comment).toBe("数字が無い");
    expect((await t.call("GET", "/api/orgs/EX/initiative-drafts")).body).toEqual([]);
    expect((await t.call("GET", "/api/orgs")).body[0].waiting).toBe(0);
    expect((await t.call("POST", `/api/initiative-drafts/${d2.id}/approve`)).status).toBe(409);
  });

  it("files a task under an initiative", async () => {
    const i = await t.store.createInitiative(orgId, { name: "A" });
    const res = await t.call("POST", "/api/orgs/EX/tasks", { title: "x", url: "https://e.com/1", initiative: i.key });
    expect(res.body.initiative).toBe(i.key);
    await t.store.createTask(orgId, { title: "y", attachments: SRC, definition: DEF });
    expect((await t.call("PATCH", `/api/tasks/${res.body.id}`, {})).status).toBe(400);
  });
});
