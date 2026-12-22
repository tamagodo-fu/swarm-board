// Which tasks an initiative counts. Pure: the store, the server, the runner and the web screens share it.
import type { Initiative, Task } from "./types.ts";

type Linked = Pick<Task, "orgId" | "initiative" | "project">;

/** The initiative named on the task wins; without one, every initiative its project is listed on. */
export function initiativesOf(task: Linked, all: readonly Initiative[]): Initiative[] {
  // `all` may span orgs, where the same key or project name is another org's.
  const own = all.filter((i) => i.orgId === task.orgId);
  if (task.initiative) return own.filter((i) => i.key === task.initiative);
  return task.project ? own.filter((i) => i.projects.includes(task.project!)) : [];
}

/** The one key to show or record for a task: its own, else the first its project gives. */
export const initiativeKeyOf = (task: Linked, all: readonly Initiative[]): string | null => task.initiative ?? initiativesOf(task, all)[0]?.key ?? null;

/** The key and the keys of every initiative nested under it (a cycle, possible in imported data, ends it). */
export function subtreeOf(key: string, all: readonly Pick<Initiative, "key" | "parentKey">[]): Set<string> {
  const keys = new Set([key]);
  // a Set grows while it is walked, so this reaches every depth
  for (const k of keys) for (const i of all) if (i.parentKey === k) keys.add(i.key);
  return keys;
}

/** The initiative's own tasks (a parent does not count its children's). Canceled ones are left out unless asked. */
export function tasksIn<T extends Linked & Pick<Task, "state">>(key: string, all: readonly Initiative[], tasks: readonly T[], o: { includeCanceled?: boolean } = {}): T[] {
  return tasks.filter((t) => (o.includeCanceled || t.state.name !== "Canceled") && initiativesOf(t, all).some((i) => i.key === key));
}

/** Done out of all (canceled ones do not count). */
export function progressOf(tasks: readonly Pick<Task, "state">[]): { done: number; total: number } {
  const live = tasks.filter((t) => t.state.name !== "Canceled");
  return { done: live.filter((t) => t.state.name === "Done").length, total: live.length };
}

/**
 * The week (its Monday, YYYY-MM-DD, Japan time) a draft made at `at` reports on. Drafts are made on Sunday
 * evening; a runner that was asleep then makes them on Monday, still about the week just ended, so the day
 * before `at` decides.
 */
export function reportWeekOf(at: string): string {
  const jst = new Date(Date.parse(at) + 9 * 3600_000 - 86400_000);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - ((jst.getUTCDay() + 6) % 7))).toISOString().slice(0, 10);
}
