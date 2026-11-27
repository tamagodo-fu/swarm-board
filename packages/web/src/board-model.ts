// What the Board and the List show: lanes / groups by state. Pure functions only.
import type { StateName, Task } from "@swarm-board/core/types";
import { ALLOWED, colOf, STATE_OF, type Col } from "./view.ts";

export interface Lane {
  col: Col;
  title: string;
  tasks: Task[];
}

export const LANE_TITLE: Record<Col, string> = {
  define: "Triage", backlog: "Backlog", todo: "Todo", doing: "In Progress", review: "In Review", done: "Done", archive: "Archived",
};
const OPEN_COLS: Col[] = ["define", "backlog", "todo", "doing", "review", "done"];
const DONE_DAYS = 7;

/** Done older than a week stays out of sight until asked for (a landing card is always shown). */
const recent = (t: Task, now: number) => t.landing || now - new Date(t.stateChangedAt).getTime() <= DONE_DAYS * 86400000;

function lanesOf(tasks: Task[], cols: Col[], now: number, showAllDone: boolean): Lane[] {
  return cols.map((col) => ({
    col,
    title: LANE_TITLE[col],
    tasks: tasks.filter((t) => colOf(t) === col && (col !== "done" || showAllDone || recent(t, now))),
  }));
}

export function boardLanes(tasks: Task[], now: number, showAllDone: boolean) {
  const done = tasks.filter((t) => colOf(t) === "done");
  return {
    lanes: lanesOf(tasks, OPEN_COLS, now, showAllDone),
    canceled: tasks.filter((t) => colOf(t) === "archive").length,
    olderDone: showAllDone ? 0 : done.filter((t) => !recent(t, now)).length,
  };
}

/** The List: one group per state that has rows, Archived last. */
export const listGroups = (tasks: Task[], now: number, showAllDone: boolean): Lane[] =>
  lanesOf(tasks, [...OPEN_COLS, "archive"], now, showAllDone).filter((l) => l.tasks.length);

/** Where a human may move the card (core HUMAN_MOVES), as lanes. */
export const movesFrom = (t: Task): Lane[] => ALLOWED[colOf(t)].map((col) => ({ col, title: LANE_TITLE[col], tasks: [] }));

export type MoveCheck = { kind: "same" } | { kind: "move"; to: StateName } | { kind: "needs-comment" } | { kind: "refused"; reason: string };

/** What a drop or a menu pick does: the same moves as the server allows; its own rules (definition, attachment) the server answers. */
export function checkMove(t: Task, to: Col): MoveCheck {
  const from = colOf(t);
  if (from === to) return { kind: "same" };
  if (!ALLOWED[from].includes(to)) {
    const can = movesFrom(t).map((m) => m.title).join("・");
    const why = to === "doing" || to === "review" ? "(In Progress・In Review へは runner と agent が動かします)" : "";
    return { kind: "refused", reason: `${LANE_TITLE[from]} から ${LANE_TITLE[to]} へは動かせません。動かせるのは ${can} だけです${why}` };
  }
  if (from === "review" && to === "doing") return { kind: "needs-comment" };
  return { kind: "move", to: STATE_OF[to] };
}
