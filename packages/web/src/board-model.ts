// What the Board and the List show: lanes / groups by state. Pure functions only.
import type { StateName, Task } from "@swarm-board/core/types";
import { colOf, STATE_OF, USUAL, type Col } from "./view.ts";

export interface Lane {
  col: Col;
  title: string;
  tasks: Task[];
}

export const LANE_TITLE: Record<Col, string> = {
  define: "Draft", backlog: "On Hold", todo: "Todo", doing: "In Progress", review: "In Review", done: "Done", archive: "Archived",
};
const OPEN_COLS: Col[] = ["define", "todo", "doing", "review", "done", "backlog"]; // On Hold sits next to Archived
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

const lane = (col: Col): Lane => ({ col, title: LANE_TITLE[col], tasks: [] });

/** Where the card can go, as lanes: the usual next states, then every other state. */
export function movesFrom(t: Task): { usual: Lane[]; others: Lane[] } {
  const from = colOf(t);
  const others = [...OPEN_COLS, "archive" as const].filter((c) => c !== from && !USUAL[from].includes(c));
  return { usual: USUAL[from].map(lane), others: others.map(lane) };
}

export type MoveCheck = { kind: "same" } | { kind: "move"; to: StateName };

/** What a drop or a menu pick does. */
export const checkMove = (t: Task, to: Col): MoveCheck => (colOf(t) === to ? { kind: "same" } : { kind: "move", to: STATE_OF[to] });
