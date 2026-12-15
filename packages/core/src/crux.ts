// What the weekly crux review counts the same way every week: whether each goal still has its large task open, and
// the fixed measures of how the board's work flows. Pure, so a past day can be counted again.
import type { StateName, Task } from "./types.ts";

/** Marks the one large task a goal keeps: its outcome is that the goal's measure moved. */
export const KR_TASK_LABEL = "kr-task";

const JST_MS = 9 * 3600_000;
const DAY_MS = 24 * 3600_000;
const REVIEW_STALE_MS = 72 * 3600_000;

export interface CruxFacts {
  /** Open large tasks of each goal asked about, in the order asked. Empty: the goal needs one proposed. */
  goals: { key: string; tasks: { identifier: string; title: string; state: StateName; dueDate: string | null }[] }[];
  /** Tasks completed in the 7 days `from`..`to` (Japan time): how many name an initiative, how many took 2 runs or more. */
  done: { from: string; to: string; total: number; withInitiative: number; rerun: number };
  /** In Review now (not as of `date`). */
  review: { waiting: number; over72h: number };
}

const day = (ms: number) => new Date(ms + JST_MS).toISOString().slice(0, 10);

/** `date` (YYYY-MM-DD, Japan time; default today) is the day after the last one counted. */
export function cruxFacts(tasks: readonly Task[], goals: readonly string[], o: { now: Date; date?: string }): CruxFacts {
  const end = Date.parse(`${o.date ?? day(o.now.getTime())}T00:00:00Z`) - JST_MS;
  const start = end - 7 * DAY_MS;
  const open = tasks.filter((t) => !t.archivedAt);
  const done = tasks.filter((t) => {
    const at = t.state.name === "Done" && t.completedAt ? Date.parse(t.completedAt) : NaN;
    return at >= start && at < end;
  });
  const waiting = open.filter((t) => t.state.name === "In Review");
  return {
    goals: goals.map((key) => ({
      key,
      tasks: open
        .filter((t) => t.initiative === key && t.labels.includes(KR_TASK_LABEL) && t.state.name !== "Done" && t.state.name !== "Canceled")
        .map((t) => ({ identifier: t.identifier, title: t.title, state: t.state.name, dueDate: t.dueDate })),
    })),
    done: { from: day(start), to: day(end - DAY_MS), total: done.length, withInitiative: done.filter((t) => t.initiative).length, rerun: done.filter((t) => t.runs.length >= 2).length },
    review: { waiting: waiting.length, over72h: waiting.filter((t) => o.now.getTime() - Date.parse(t.stateChangedAt) > REVIEW_STALE_MS).length },
  };
}
