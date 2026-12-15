import { describe, expect, it } from "vitest";
import { cruxFacts, stateOf, type StateName, type Task } from "../src/index.ts";

let n = 0;
const task = (state: StateName, patch: Partial<Task> = {}): Task =>
  ({ identifier: `EX-${++n}`, title: `t${n}`, state: stateOf(state), labels: [], initiative: null, dueDate: null, completedAt: null, archivedAt: null, stateChangedAt: "2026-03-09T00:00:00.000Z", runs: [], ...patch }) as Task;
const run = {} as Task["runs"][number];
const NOW = new Date("2026-03-10T03:00:00.000Z"); // 12:00 on 3/10 in Japan

describe("cruxFacts: the large task each goal keeps open", () => {
  it("counts only open kr-task tasks that name the goal itself", () => {
    const big = task("Triage", { labels: ["kr-task"], initiative: "KR1", dueDate: "2026-03-31" });
    const facts = cruxFacts(
      [
        big,
        task("Todo", { initiative: "KR2" }), // not marked as the large one
        task("Done", { labels: ["kr-task"], initiative: "KR2" }),
        task("Canceled", { labels: ["kr-task"], initiative: "KR2" }),
        task("Backlog", { labels: ["kr-task"], initiative: "KR2", archivedAt: "2026-03-01T00:00:00.000Z" }),
        task("Todo", { labels: ["kr-task"], initiative: "KR2-child" }),
      ],
      ["KR1", "KR2"],
      { now: NOW },
    );
    expect(facts.goals).toEqual([
      { key: "KR1", tasks: [{ identifier: big.identifier, title: big.title, state: "Triage", dueDate: "2026-03-31" }] },
      { key: "KR2", tasks: [] },
    ]);
  });
});

describe("cruxFacts: the fixed measures", () => {
  it("counts Done over the 7 days before today (Japan time)", () => {
    const done = (completedAt: string, patch: Partial<Task> = {}) => task("Done", { completedAt, ...patch });
    const facts = cruxFacts(
      [
        done("2026-03-02T15:00:00.000Z", { initiative: "KR1", runs: [run, run] }), // 3/3 00:00: the first moment in
        done("2026-03-09T14:59:59.000Z", { runs: [run] }), // 3/9 23:59: the last one in
        done("2026-03-02T14:59:59.000Z", { initiative: "KR1" }), // the day before the window
        done("2026-03-09T15:00:00.000Z", { initiative: "KR1" }), // today
      ],
      [],
      { now: NOW },
    );
    expect(facts.done).toEqual({ from: "2026-03-03", to: "2026-03-09", total: 2, withInitiative: 1, rerun: 1 });
  });

  it("takes the window of another day with `date`", () => {
    const facts = cruxFacts([task("Done", { completedAt: "2026-02-28T03:00:00.000Z" })], [], { now: NOW, date: "2026-03-01" });
    expect(facts.done).toMatchObject({ from: "2026-02-22", to: "2026-02-28", total: 1 });
  });

  it("counts what waits in In Review now, and what has waited over 72 hours", () => {
    const facts = cruxFacts(
      [
        task("In Review", { stateChangedAt: "2026-03-07T02:00:00.000Z" }),
        task("In Review", { stateChangedAt: "2026-03-07T04:00:00.000Z" }),
        task("In Review", { stateChangedAt: "2026-03-01T00:00:00.000Z", archivedAt: "2026-03-02T00:00:00.000Z" }),
        task("In Progress"),
      ],
      [],
      { now: NOW },
    );
    expect(facts.review).toEqual({ waiting: 2, over72h: 1 });
  });
});
