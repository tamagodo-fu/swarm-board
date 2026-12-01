import type { StateName, Task } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { boardLanes, checkMove, listGroups, movesFrom } from "../src/board-model.ts";
import { COL_OF, STATE_OF, USUAL } from "../src/view.ts";

const NOW = new Date("2026-11-26T12:00:00Z").getTime();
const daysAgo = (d: number) => new Date(NOW - d * 86400000).toISOString();
let n = 0;
const task = (state: StateName, x: Partial<Task> = {}): Task =>
  ({ id: `t${++n}`, identifier: `EX-${n}`, title: `task ${n}`, state: { name: state }, landing: false, stateChangedAt: daysAgo(0), updatedAt: daysAgo(0), ...x }) as unknown as Task;

describe("board lanes", () => {
  it("shows six lanes, On Hold last (next to Archived); Canceled is only a count", () => {
    const b = boardLanes([task("Triage"), task("Canceled"), task("Canceled"), task("In Review")]);

    expect(b.lanes.map((l) => l.title)).toEqual(["Draft", "Todo", "In Progress", "In Review", "Done", "On Hold"]);
    expect(b.canceled).toBe(2);
    expect(b.lanes.flatMap((l) => l.tasks).length).toBe(2);
  });

  /** `n` tasks in `state`, updated 1..n days ago, given oldest first. */
  const aged = (state: StateName, n: number) => Array.from({ length: n }, (_, i) => task(state, { updatedAt: daysAgo(n - i) }));
  const laneOf = (b: ReturnType<typeof boardLanes>, col: string) => b.lanes.find((l) => l.col === col)!;

  it.each([["Done", "done"], ["Backlog", "backlog"]] as const)("%s shows the 10 last updated, newest first, until you ask for all", (state, col) => {
    const tasks = aged(state, 12);
    const newestFirst = [...tasks].reverse();

    const short = laneOf(boardLanes(tasks), col);
    expect(short.tasks).toEqual(newestFirst.slice(0, 10));
    expect(short.total).toBe(12);

    expect(laneOf(boardLanes(tasks, new Set([col])), col).tasks).toEqual(newestFirst);
  });

  it("an old Done task is shown while the lane has room", () => {
    const old = task("Done", { updatedAt: daysAgo(90), stateChangedAt: daysAgo(90) });
    expect(laneOf(boardLanes([old]), "done").tasks).toEqual([old]);
  });

  it("the lanes waiting for work show every task, in the order given", () => {
    const tasks = aged("Todo", 12);
    expect(laneOf(boardLanes(tasks), "todo").tasks).toEqual(tasks);
  });

  it("a card being sent is shown even when it is older than the 10", () => {
    const sending = task("In Review", { landing: true, updatedAt: daysAgo(30) } as Partial<Task>);
    expect(laneOf(boardLanes([...aged("Done", 11), sending]), "done").tasks).toContain(sending);
  });

  it("a card being sent (landing) sits in Done", () => {
    const sending = task("In Review", { landing: true } as Partial<Task>);
    expect(boardLanes([sending]).lanes.find((l) => l.col === "done")!.tasks).toEqual([sending]);
  });
});

describe("list groups", () => {
  it("groups rows by state, skips empty states, and keeps Archived (the ledger's Canceled) last", () => {
    const a = task("Todo");
    const c = task("Canceled");
    const b = task("Triage");

    expect(listGroups([a, c, b]).map((g) => [g.title, g.tasks])).toEqual([["Draft", [b]], ["Todo", [a]], ["Archived", [c]]]);
  });

  it("Archived rows are also cut to the 10 last updated", () => {
    const tasks = Array.from({ length: 11 }, (_, i) => task("Canceled", { updatedAt: daysAgo(11 - i) }));

    const [group] = listGroups(tasks);
    expect(group!.tasks).toEqual([...tasks].reverse().slice(0, 10));
    expect(group!.total).toBe(11);
    expect(listGroups(tasks, new Set(["archive"]))[0]!.tasks).toHaveLength(11);
  });
});

describe("moving a card (drag or the state menu)", () => {
  const titles = (t: Task) => {
    const m = movesFrom(t);
    return [m.usual.map((l) => l.title), m.others.map((l) => l.title)];
  };

  it("offers the usual next states first, then every other state, Canceled shown as Archived", () => {
    expect(titles(task("Triage"))).toEqual([["Todo", "On Hold", "Archived"], ["In Progress", "In Review", "Done"]]);
    expect(titles(task("In Progress"))).toEqual([["Archived"], ["Draft", "Todo", "In Review", "Done", "On Hold"]]);
    expect(titles(task("Canceled"))).toEqual([["Draft"], ["Todo", "In Progress", "In Review", "Done", "On Hold"]]);
  });

  it("every move goes to the ledger's state, on or off the usual route", () => {
    expect(checkMove(task("Triage"), "todo")).toEqual({ kind: "move", to: "Todo" });
    expect(checkMove(task("Todo"), "doing")).toEqual({ kind: "move", to: "In Progress" });
    expect(checkMove(task("In Review"), "doing")).toEqual({ kind: "move", to: "In Progress" });
    expect(checkMove(task("Canceled"), "done")).toEqual({ kind: "move", to: "Done" });
  });

  it("dropping on its own lane does nothing", () => {
    expect(checkMove(task("Backlog"), "backlog")).toEqual({ kind: "same" });
  });
});

describe("the screen's usual route", () => {
  it("is core's HUMAN_MOVES (the web cannot load core's runtime, so it keeps a copy)", async () => {
    const { HUMAN_MOVES } = await import("@swarm-board/core");
    for (const [from, tos] of Object.entries(HUMAN_MOVES)) {
      expect(USUAL[COL_OF[from as StateName]].map((c) => STATE_OF[c])).toEqual(tos);
    }
  });
});
