import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

describe("sb initiatives", () => {
  it("creates, lists, edits and reads one back with its updates", async () => {
    const { sb } = await board();
    expect((await sb(["initiatives", "create", "--name", "Faster delivery", "--status", "Active", "--owner", "you", "--target", "2027-03-31", "--project", "example-hub"])).stdout).toBe(
      "IN-1\tActive\t—\tFaster delivery\n",
    );
    await sb(["initiatives", "create", "--name", "Support", "--parent", "IN-1"]);
    await sb(["initiatives", "update", "IN-1", "--owner", "none", "--target", "none", "--project", "none", "--name", "Delivery"]);
    expect((await sb(["initiatives", "post", "IN-1", "--health", "at-risk", "--body", "-"], { stdin: "slipping\n" })).code).toBe(0);
    expect((await sb(["initiatives", "list"])).stdout).toBe("IN-1\tActive\tAt risk\tDelivery\nIN-2\tPlanned\t—\tSupport\n");
    const got = (await sb(["initiatives", "get", "IN-1", "--json"])).json();
    expect(got).toMatchObject({ owner: null, targetDate: null, projects: [], health: "atRisk", progress: { done: 0, total: 0 }, updates: [{ body: "slipping" }] });
    expect((await sb(["initiatives", "get", "IN-9"])).stderr).toMatch(/not_found/);
    expect((await sb(["initiatives", "post", "IN-1", "--health", "good", "--body", "x"])).stderr).toMatch(/on-track/);
  });

  it("assigns a task, files one into it, and refuses an unknown key", async () => {
    const { sb } = await board();
    await sb(["initiatives", "create", "--name", "A"]);
    expect((await sb(["tasks", "create", "--title", "x", "--initiative", "IN-1", "--json"])).json().initiative).toBe("IN-1");
    expect((await sb(["tasks", "create", "--title", "y", "--initiative", "IN-9"])).stderr).toMatch(/not_found/);
    await sb(["tasks", "create", "--title", "z"]);
    await sb(["initiatives", "assign", "EX-2", "IN-1"]);
    expect((await sb(["tasks", "list", "--initiative", "IN-1"])).stdout).toContain("EX-2");
    await sb(["initiatives", "assign", "EX-2", "none"]);
    expect((await sb(["tasks", "list", "--initiative", "IN-1"])).stdout).not.toContain("EX-2");
    expect((await sb(["initiatives", "assign", "EX-2", "IN-9"])).stderr).toMatch(/not_found/);
  });

  it("shows imported ones as managed outside", async () => {
    const { store, org, sb } = await board();
    await store.importInitiatives(org.id, [{ key: "team/KR1", name: "KR1" }]);
    expect((await sb(["initiatives", "list"])).stdout).toBe("team/KR1\t外部で管理\t外部で管理\tKR1\n");
    expect((await sb(["initiatives", "update", "team/KR1", "--name", "x"])).stderr).toMatch(/outside/);
    expect((await sb(["initiatives", "post", "team/KR1", "--health", "on-track", "--body", "board view"])).code).toBe(0);
  });

  it("lists drafts, and approves (with your corrections) or rejects them, the oldest of an initiative first", async () => {
    const { store, org, sb } = await board();
    await sb(["initiatives", "create", "--name", "A"]);
    const chiefOfStaff = { kind: "agent", name: "chief-of-staff" } as const;
    await store.draftInitiativeUpdate(org.id, "IN-1", { health: "onTrack", body: "draft one" }, chiefOfStaff);
    expect((await sb(["initiatives", "drafts"])).stdout).toBe("IN-1\tOn track\tdraft one\n");
    expect((await sb(["initiatives", "approve", "IN-1", "--body", "corrected"])).code).toBe(0);
    expect((await store.listInitiativeUpdates(org.id, "IN-1")).map((u) => u.body)).toEqual(["corrected"]);
    await store.draftInitiativeUpdate(org.id, "IN-1", { health: "onTrack", body: "two" }, chiefOfStaff);
    expect((await sb(["initiatives", "reject", "IN-1"])).code).toBe(0);
    expect((await sb(["initiatives", "drafts"])).stdout).toBe("");
    expect((await sb(["initiatives", "approve", "IN-1"])).stderr).toMatch(/not_found/);

    await sb(["initiatives", "create", "--name", "B"]);
    await store.draftInitiativeUpdate(org.id, "IN-1", { health: "onTrack", body: "week 1" }, chiefOfStaff);
    await store.draftInitiativeUpdate(org.id, "IN-1", { health: "onTrack", body: "week 2" }, chiefOfStaff);
    await store.draftInitiativeUpdate(org.id, "IN-2", { health: "onTrack", body: "of B" }, chiefOfStaff);
    await sb(["initiatives", "reject", "IN-1"]);
    expect((await store.listInitiativeDrafts(org.id)).map((d) => d.body).sort()).toEqual(["of B", "week 2"]);
    expect((await sb(["initiatives", "approve", "--all"])).code).toBe(0);
    expect(await store.listInitiativeDrafts(org.id)).toEqual([]);
  });

  it("refuses the writes of the person where an agent runs", async () => {
    const { sb } = await board({ SWARM_BOARD_AGENT: "codex" });
    for (const argv of [["create", "--name", "x"], ["update", "IN-1", "--name", "x"], ["post", "IN-1", "--health", "on-track", "--body", "x"], ["approve", "IN-1"], ["reject", "IN-1"], ["assign", "EX-1", "none"]]) {
      expect((await sb(["initiatives", ...argv])).stderr).toMatch(/human operation/);
    }
    expect((await sb(["initiatives", "list"])).code).toBe(0);
  });
});
