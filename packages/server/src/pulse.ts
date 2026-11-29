import type { InitiativeUpdate, Store } from "@swarm-board/core";

export interface Pulse {
  /** The last 7 days. */
  from: string;
  to: string;
  /** Tasks completed in them… */
  done: number;
  /** …of which had no FB (approved on the first output). */
  doneWithoutFeedback: number;
  /** Share of completed tasks that got at least one FB (0–1, null when nothing was done). */
  feedbackRate: number | null;
  /** Active decision rules (判断ルール, handoffs) that agents search at judgement calls. */
  handoffs: number;
  /** Posted initiative updates, newest first (the latest `FEED` of them). */
  updates: InitiativeUpdate[];
  /** Completed tasks in each 7 days up to now, oldest first. */
  completions: Array<{ from: string; done: number }>;
}

const WEEK_MS = 7 * 86400_000;
const FEED = 100;

export async function pulse(store: Store, orgId: string, weeks: number, now = new Date()): Promise<Pulse> {
  const back = (n: number) => new Date(now.getTime() - n * WEEK_MS).toISOString();
  const from = back(1);
  const finished = (await store.listTasks(orgId, { includeCanceled: true })).filter((t) => t.state.name === "Done" && t.completedAt);
  const done = finished.filter((t) => t.completedAt! >= from);
  const withFb = await Promise.all(done.map(async (t) => (await store.listEvents(t.id)).some((e) => e.type === "feedback")));
  const fb = withFb.filter(Boolean).length;
  const completions = Array.from({ length: weeks }, (_, i) => {
    const start = back(weeks - i);
    const end = back(weeks - i - 1);
    const last = i === weeks - 1;
    return { from: start, done: finished.filter((t) => t.completedAt! >= start && (last || t.completedAt! < end)).length };
  });
  return {
    from,
    to: now.toISOString(),
    done: done.length,
    doneWithoutFeedback: done.length - fb,
    feedbackRate: done.length ? fb / done.length : null,
    handoffs: (await store.listHandoffs(orgId)).filter((h) => !h.retiredAt).length,
    updates: (await store.listInitiativeUpdates(orgId)).slice(0, FEED),
    completions,
  };
}
