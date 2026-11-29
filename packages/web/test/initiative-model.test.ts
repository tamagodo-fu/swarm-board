import type { Initiative, InitiativeUpdate } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { draftWeeks, healthRows, treeRows } from "../src/initiative-model.ts";

const i = (key: string, x: Partial<Initiative> = {}) => ({ key, name: key, parentKey: null, latestUpdate: null, missingSince: null, status: "Active", ...x }) as Initiative;
const u = (health: InitiativeUpdate["health"], createdAt: string) => ({ health, createdAt }) as InitiativeUpdate;

describe("initiative tree", () => {
  it("lists children under their parent at any depth, keeping a missing parent's child at the top", () => {
    const all = [i("kr", { parentKey: "o" }), i("o"), i("sub", { parentKey: "kr" }), i("orphan", { parentKey: "gone" })];
    expect(treeRows(all).map((r) => [r.initiative.key, r.depth])).toEqual([["o", 0], ["kr", 1], ["sub", 2], ["orphan", 0]]);
  });

  it("still lists initiatives whose imported parents make a loop", () => {
    const all = [i("a", { parentKey: "b" }), i("b", { parentKey: "a" })];
    expect(treeRows(all).map((r) => [r.initiative.key, r.depth])).toEqual([["a", 0], ["b", 1]]);
  });
});

describe("latest health of every initiative", () => {
  it("orders off track, at risk, on track, then the ones with no update in two weeks (gray)", () => {
    const now = Date.parse("2026-11-29T00:00:00.000Z");
    const fresh = "2026-11-24T00:00:00.000Z";
    const rows = healthRows(
      [
        i("none"),
        i("on", { latestUpdate: u("onTrack", fresh) }),
        i("old", { latestUpdate: u("offTrack", "2026-11-01T00:00:00.000Z") }),
        i("off", { latestUpdate: u("offTrack", fresh) }),
        i("risk", { latestUpdate: u("atRisk", fresh) }),
        i("done", { status: "Completed" }),
        i("gone", { missingSince: fresh }),
      ],
      now,
    );
    expect(rows.map((r) => [r.initiative.key, r.health])).toEqual([["off", "offTrack"], ["risk", "atRisk"], ["on", "onTrack"], ["old", null], ["none", null]]);
  });
});

describe("weekly report", () => {
  it("is one per week of drafts, newest week first", () => {
    const d = (id: string, createdAt: string) => ({ id, createdAt }) as InitiativeUpdate;
    const weeks = draftWeeks([d("1", "2026-11-22T11:00:00.000Z"), d("2", "2026-11-29T11:00:00.000Z"), d("3", "2026-11-22T12:00:00.000Z")]);
    expect(weeks.map((w) => [w.week, w.drafts.map((x) => x.id)])).toEqual([["2026-11-23", ["2"]], ["2026-11-16", ["1", "3"]]]);
  });
});
