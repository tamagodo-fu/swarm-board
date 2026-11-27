import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

const GOALS = [
  { key: "room/O1", type: "Objective" as const, kind: null, parentKey: null, objectiveKey: null, statement: "AI native", milestone: null, source: "okr.yaml", version: "v1" },
  { key: "room/KR1-1", type: "Key Result" as const, kind: "committed", parentKey: "room/O1", objectiveKey: "room/O1", statement: "10 agents", milestone: "Q4", source: "okr.yaml", version: "v1" },
];

describe("sb goals / inbox / orgs", () => {
  it("goals list shows the synced goals", async () => {
    const { store, org, sb } = await board();
    await store.syncGoals(org.id, "okr.yaml", GOALS);
    expect((await sb(["goals", "list"])).stdout).toBe("room/KR1-1\tKey Result\t10 agents\nroom/O1\tObjective\tAI native\n");
  });

  it("goals get returns one goal by key, or not_found", async () => {
    const { store, org, sb } = await board();
    await store.syncGoals(org.id, "okr.yaml", GOALS);
    expect((await sb(["goals", "get", "room/KR1-1", "--json"])).json()).toMatchObject({ statement: "10 agents", parentKey: "room/O1" });
    expect((await sb(["goals", "get", "room/nope"])).stderr).toMatch(/not_found/);
  });

  it("inbox next gives the one item waiting on you", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "define me", goal: "g", definition: DEF, attachments: ATT });
    const r = await sb(["inbox", "next", "--json"]);
    expect(r.json()).toMatchObject({ kind: "definition", task: { identifier: "EX-1" } });
    expect((await sb(["inbox", "next"])).stdout).toMatch(/^definition\tEX-1\tdefine me/);
  });

  it("inbox next says so when nothing is waiting", async () => {
    const { sb } = await board();
    const r = await sb(["inbox", "next", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toBeNull();
  });

  it("orgs create adds an org that tasks can be filed in", async () => {
    const { sb } = await board();
    expect((await sb(["orgs", "create", "--key", "PER", "--name", "Personal"])).code).toBe(0);
    expect((await sb(["orgs", "list"])).stdout).toBe("EX\tExample\nPER\tPersonal\n");
    await sb(["tasks", "create", "--org", "PER", "--title", "gym"]);
    expect((await sb(["tasks", "list", "--org", "PER", "--json"])).json()[0].identifier).toBe("PER-1");
  });
});
