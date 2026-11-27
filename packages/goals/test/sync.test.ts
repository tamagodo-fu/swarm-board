import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Goal, openSqliteStore, type Store } from "@swarm-board/core";
import { afterEach, describe, expect, it } from "vitest";
import { syncOrgGoals } from "../src/index.ts";

const FIXTURE = join(import.meta.dirname, "fixtures/okr");

let store: Store;
afterEach(async () => store?.close());

async function setup(goals: unknown) {
  store = await openSqliteStore(":memory:");
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const orgDir = mkdtempSync(join(tmpdir(), "sb-org-"));
  writeFileSync(join(orgDir, "tools.json"), JSON.stringify({ goals }));
  return { org, orgDir };
}

describe("syncOrgGoals", () => {
  it("copies every Objective and Key Result with the yaml IDs as <team>/<id>", async () => {
    const { org, orgDir } = await setup({ type: "okr-yaml", path: FIXTURE });
    await syncOrgGoals(store, org.id, orgDir);
    expect((await store.listGoals(org.id)).map((g) => g.key)).toEqual([
      "child-team/KR1-1",
      "child-team/KR1-9",
      "child-team/O1",
      "root-team/KR1-1",
      "root-team/KR1-2",
      "root-team/KR2-1",
      "root-team/O1",
      "root-team/O2",
    ]);
  });

  it("copies type, kind, the tree, the 2027-03 milestone, source and version", async () => {
    const { org, orgDir } = await setup({ type: "okr-yaml", path: FIXTURE });
    await syncOrgGoals(store, org.id, orgDir);
    const byKey = new Map((await store.listGoals(org.id)).map((g) => [g.key, g]));
    expect(byKey.get("root-team/O1")).toMatchObject({
      type: "Objective",
      kind: null,
      parentKey: null,
      objectiveKey: null,
      statement: "Delivery is\nfast",
      milestone: null,
      version: "7",
    });
    expect(byKey.get("root-team/KR2-1")).toMatchObject({
      type: "Key Result",
      kind: "linked",
      parentKey: "root-team/O2",
      objectiveKey: "root-team/O2",
      milestone: "-30%",
    });
    expect(byKey.get("child-team/O1")).toMatchObject({ parentKey: "root-team/O1", version: "2" });
    expect(byKey.get("child-team/KR1-1")).toMatchObject({
      kind: "aspirational",
      parentKey: "root-team/KR1-1",
      objectiveKey: "child-team/O1",
      milestone: "all three at ideal",
    });
    // no parent_id → hangs under its own Objective; an empty milestone is no milestone
    expect(byKey.get("child-team/KR1-9")).toMatchObject({ parentKey: "child-team/O1", milestone: null });
    expect(byKey.get("child-team/KR1-9")?.source).toBe(FIXTURE);
  });

  it("gives the same goals however many times it runs, and drops goals removed from the yaml", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-okr-"));
    cpSync(FIXTURE, dir, { recursive: true });
    const { org, orgDir } = await setup({ type: "okr-yaml", path: dir });
    const strip = (gs: Goal[]) => gs.map(({ syncedAt: _, ...g }) => g);
    const first = strip((await syncOrgGoals(store, org.id, orgDir))!);
    expect(strip((await syncOrgGoals(store, org.id, orgDir))!)).toEqual(first);

    rmSync(join(dir, "okr-child.yaml"));
    await syncOrgGoals(store, org.id, orgDir);
    expect((await store.listGoals(org.id)).map((g) => g.key)).toEqual([
      "root-team/KR1-1",
      "root-team/KR1-2",
      "root-team/KR2-1",
      "root-team/O1",
      "root-team/O2",
    ]);
  });

  it("does nothing for an Org without a goals source", async () => {
    const { org, orgDir } = await setup(null);
    expect(await syncOrgGoals(store, org.id, orgDir)).toBeNull();
    expect(await store.listGoals(org.id)).toEqual([]);
  });

  it("resolves a relative path against the org folder", async () => {
    const { org, orgDir } = await setup({ type: "okr-yaml", path: "okr" });
    cpSync(FIXTURE, join(orgDir, "okr"), { recursive: true });
    expect(await syncOrgGoals(store, org.id, orgDir)).toHaveLength(8);
  });
});

describe("orgs/example", () => {
  it("syncs its sample goals as shipped", async () => {
    store = await openSqliteStore(":memory:");
    const org = await store.createOrg({ key: "EX", name: "Example" });
    await syncOrgGoals(store, org.id, join(import.meta.dirname, "../../../orgs/example"));
    expect((await store.listGoals(org.id)).map((g) => [g.key, g.parentKey])).toEqual([
      ["example-company/KR1-1", "example-company/O1"],
      ["example-company/O1", null],
      ["example-support/KR1-1", "example-company/KR1-1"],
      ["example-support/O1", "example-company/O1"],
    ]);
  });
});
