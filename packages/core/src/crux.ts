// What the weekly crux review counts the same way every week: the fixed measures of how the board's work flows.
// Pure, so a past day can be counted again.
import type { Task } from "./types.ts";

const JST_MS = 9 * 3600_000;
const DAY_MS = 24 * 3600_000;
const REVIEW_STALE_MS = 72 * 3600_000;

export interface CruxFacts {
  /** Tasks completed in the 7 days `from`..`to` (Japan time): how many name an initiative, how many took 2 runs or more. */
  done: { from: string; to: string; total: number; withInitiative: number; rerun: number };
  /** In Review now (not as of `date`). */
  review: { waiting: number; over72h: number };
}

const day = (ms: number) => new Date(ms + JST_MS).toISOString().slice(0, 10);

/** `date` (YYYY-MM-DD, Japan time; default today) is the day after the last one counted. */
export function cruxFacts(tasks: readonly Task[], o: { now: Date; date?: string }): CruxFacts {
  const end = Date.parse(`${o.date ?? day(o.now.getTime())}T00:00:00Z`) - JST_MS;
  const start = end - 7 * DAY_MS;
  const open = tasks.filter((t) => !t.archivedAt);
  const done = tasks.filter((t) => {
    const at = t.state.name === "Done" && t.completedAt ? Date.parse(t.completedAt) : NaN;
    return at >= start && at < end;
  });
  const waiting = open.filter((t) => t.state.name === "In Review");
  return {
    done: { from: day(start), to: day(end - DAY_MS), total: done.length, withInitiative: done.filter((t) => t.initiative).length, rerun: done.filter((t) => t.runs.length >= 2).length },
    review: { waiting: waiting.length, over72h: waiting.filter((t) => o.now.getTime() - Date.parse(t.stateChangedAt) > REVIEW_STALE_MS).length },
  };
}
