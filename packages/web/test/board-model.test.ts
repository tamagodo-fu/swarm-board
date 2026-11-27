import type { StateName, Task } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { boardLanes, checkMove, listGroups, movesFrom } from "../src/board-model.ts";
import { ALLOWED, COL_OF, STATE_OF } from "../src/view.ts";

const NOW = new Date("2026-11-26T12:00:00Z").getTime();
const daysAgo = (d: number) => new Date(NOW - d * 86400000).toISOString();
let n = 0;
const task = (state: StateName, x: Partial<Task> = {}): Task =>
  ({ id: `t${++n}`, identifier: `EX-${n}`, title: `task ${n}`, state: { name: state }, landing: false, stateChangedAt: daysAgo(0), ...x }) as unknown as Task;

describe("board lanes", () => {
  it("shows six lanes in Linear's order; Canceled is only a count", () => {
    const b = boardLanes([task("Triage"), task("Canceled"), task("Canceled"), task("In Review")], NOW, false);

    expect(b.lanes.map((l) => l.title)).toEqual(["Triage", "Backlog", "Todo", "In Progress", "In Review", "Done"]);
    expect(b.canceled).toBe(2);
    expect(b.lanes.flatMap((l) => l.tasks).length).toBe(2);
  });

  it("Done shows the last 7 days; the older ones are counted until you ask for them", () => {
    const recent = task("Done", { stateChangedAt: daysAgo(6) });
    const old = task("Done", { stateChangedAt: daysAgo(8) });

    const short = boardLanes([recent, old], NOW, false);
    expect(short.lanes.at(-1)!.tasks).toEqual([recent]);
    expect(short.olderDone).toBe(1);

    const all = boardLanes([recent, old], NOW, true);
    expect(all.lanes.at(-1)!.tasks).toEqual([recent, old]);
  });

  it("a card being sent (landing) sits in Done", () => {
    const sending = task("In Review", { landing: true } as Partial<Task>);
    expect(boardLanes([sending], NOW, false).lanes.at(-1)!.tasks).toEqual([sending]);
  });
});

describe("list groups", () => {
  it("groups rows by state, skips empty states, and keeps Archived (the ledger's Canceled) last", () => {
    const a = task("Todo");
    const c = task("Canceled");
    const b = task("Triage");

    expect(listGroups([a, c, b], NOW, false).map((g) => [g.title, g.tasks])).toEqual([["Triage", [b]], ["Todo", [a]], ["Archived", [c]]]);
  });
});

describe("moving a card (drag or the state menu)", () => {
  it("offers only the moves a human may make, Canceled shown as Archived", () => {
    expect(movesFrom(task("Triage")).map((m) => m.title)).toEqual(["Todo", "Backlog", "Archived"]);
    expect(movesFrom(task("In Progress")).map((m) => m.title)).toEqual(["Archived"]);
    expect(movesFrom(task("Canceled")).map((m) => m.title)).toEqual(["Triage"]);
  });

  it("a move a human may make goes to the ledger's state", () => {
    expect(checkMove(task("Triage"), "todo")).toEqual({ kind: "move", to: "Todo" });
    expect(checkMove(task("Done"), "archive")).toEqual({ kind: "move", to: "Canceled" });
  });

  it("dropping on its own lane does nothing", () => {
    expect(checkMove(task("Backlog"), "backlog")).toEqual({ kind: "same" });
  });

  it("a move a human may not make is refused with where it can go instead", () => {
    const r = checkMove(task("Todo"), "doing");
    expect(r.kind).toBe("refused");
    expect(r.kind === "refused" && r.reason).toContain("Todo から In Progress へは動かせません");
    expect(r.kind === "refused" && r.reason).toContain("Backlog・Archived");
  });

  it("sending back from review needs a comment first", () => {
    expect(checkMove(task("In Review"), "doing")).toEqual({ kind: "needs-comment" });
  });
});

describe("the screen's moves", () => {
  it("are core's HUMAN_MOVES (the web cannot load core's runtime, so it keeps a copy)", async () => {
    const { HUMAN_MOVES } = await import("@swarm-board/core");
    for (const [from, tos] of Object.entries(HUMAN_MOVES)) {
      expect(ALLOWED[COL_OF[from as StateName]].map((c) => STATE_OF[c])).toEqual(tos);
    }
  });

  it("a Done task can go back to Todo", () => {
    expect(checkMove(task("Done"), "todo")).toEqual({ kind: "move", to: "Todo" });
  });
});
