// What the Board and the List show: lanes / groups by state. Pure functions only.
import type { StateName, Task } from "@swarm-board/core/types";
import { colOf, STATE_OF, USUAL, type Col } from "./view.ts";

export interface Lane {
  col: Col;
  title: string;
  /** The cards shown. */
  tasks: Task[];
  /** All the cards in this state, shown or not. */
  total: number;
}

export const LANE_TITLE: Record<Col, string> = {
  define: "Draft", backlog: "On Hold", todo: "Todo", doing: "In Progress", review: "In Review", done: "Done", archive: "Archived",
};
const OPEN_COLS: Col[] = ["define", "todo", "doing", "review", "done", "backlog"]; // On Hold sits next to Archived

/** States that only pile up: they show the last updated first, up to TOP. The others wait for work and show everything. */
const CUT_COLS: ReadonlySet<Col> = new Set<Col>(["done", "backlog", "archive"]);
export const TOP = 10;
const NONE: ReadonlySet<Col> = new Set();

export const isCut = (l: Lane): boolean => CUT_COLS.has(l.col) && l.total > TOP;

/** A card being sent (landing) is always shown, however old. */
function shown(col: Col, tasks: Task[], expanded: ReadonlySet<Col>): Task[] {
  if (!CUT_COLS.has(col)) return tasks;
  const newest = [...tasks].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return expanded.has(col) ? newest : newest.filter((t, i) => i < TOP || t.landing);
}

function lanesOf(tasks: Task[], cols: Col[], expanded: ReadonlySet<Col>): Lane[] {
  return cols.map((col) => {
    const all = tasks.filter((t) => colOf(t) === col);
    return { col, title: LANE_TITLE[col], tasks: shown(col, all, expanded), total: all.length };
  });
}

export function boardLanes(tasks: Task[], expanded: ReadonlySet<Col> = NONE) {
  return {
    lanes: lanesOf(tasks, OPEN_COLS, expanded),
    canceled: tasks.filter((t) => colOf(t) === "archive").length,
  };
}

/** The List: one group per state that has rows, Archived last. */
export const listGroups = (tasks: Task[], expanded: ReadonlySet<Col> = NONE): Lane[] =>
  lanesOf(tasks, [...OPEN_COLS, "archive"], expanded).filter((l) => l.total);

const lane = (col: Col): Lane => ({ col, title: LANE_TITLE[col], tasks: [], total: 0 });

/** Where the card can go, as lanes: the usual next states, then every other state. */
export function movesFrom(t: Task): { usual: Lane[]; others: Lane[] } {
  const from = colOf(t);
  const others = [...OPEN_COLS, "archive" as const].filter((c) => c !== from && !USUAL[from].includes(c));
  return { usual: USUAL[from].map(lane), others: others.map(lane) };
}

export type MoveCheck = { kind: "same" } | { kind: "move"; to: StateName };

/** What a drop or a menu pick does. */
export const checkMove = (t: Task, to: Col): MoveCheck => (colOf(t) === to ? { kind: "same" } : { kind: "move", to: STATE_OF[to] });
