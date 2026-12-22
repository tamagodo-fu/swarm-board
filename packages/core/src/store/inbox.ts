// Inbox: everything waiting on you in one org, in the order to handle it, one at a time.
import type { InboxItem, InboxKind, Task } from "../types.ts";
import type { Ctx } from "./context.ts";
import { queryTasks } from "./load.ts";

const KIND_ORDER: Record<InboxKind, number> = { ask: 0, definition: 1, review: 2 };
const DAY = 24 * 3600_000;
const STALE_REVIEW_MS = 3 * DAY;

function toItem(t: Task, nowMs: number): InboxItem | null {
  const snoozed = !!t.putOffAt;
  const ask = t.asks.find((a) => a.status === "open");
  if (t.state.name === "In Progress" && ask) return { task: t, kind: "ask", ask, since: ask.createdAt, snoozed, stale: false };
  if (t.state.name === "In Review" && !t.landing) {
    const stale = !snoozed && nowMs - Date.parse(t.stateChangedAt) > STALE_REVIEW_MS;
    return { task: t, kind: "review", ask: null, since: t.stateChangedAt, snoozed, stale };
  }
  if (t.state.name === "Triage" && !t.drafting) return { task: t, kind: "definition", ask: null, since: t.stateChangedAt, snoozed, stale: false };
  return null;
}

/**
 * Order: put-off items (後回し) last, in the order they were put off; before them, reviews waiting more than 72 h (longest first),
 * then due within 24 h or missed in the last 2 days (earliest first),
 * then Urgent, then agent-blocking asks > definitions (no agent starts without the go) > reviews, then priority (none last),
 * then waiting longest.
 */
export function inboxOrder(nowMs: number) {
  const soon = new Date(nowMs + DAY).toISOString().slice(0, 10);
  const pri = (i: InboxItem) => (i.task.priority === 0 ? 5 : i.task.priority);
  // Due within 24 h, or missed in the last 2 days, goes first. Older misses are leftovers: ranked by importance.
  const leftover = new Date(nowMs - 2 * DAY).toISOString().slice(0, 10);
  const due = (i: InboxItem) => (i.task.dueDate && i.task.dueDate <= soon && i.task.dueDate >= leftover ? i.task.dueDate : "9999-12-31");
  return (a: InboxItem, b: InboxItem): number =>
    (a.task.putOffAt ?? "").localeCompare(b.task.putOffAt ?? "") ||
    Number(b.stale) - Number(a.stale) ||
    (a.stale && b.stale ? a.since.localeCompare(b.since) : 0) ||
    due(a).localeCompare(due(b)) ||
    Number(a.task.priority !== 1) - Number(b.task.priority !== 1) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    pri(a) - pri(b) ||
    a.since.localeCompare(b.since) ||
    a.task.number - b.task.number ||
    // the same number in two orgs
    a.task.identifier.localeCompare(b.task.identifier);
}

export function inboxApi(ctx: Ctx) {
  const api = {
    async inboxQueue(orgId: string): Promise<InboxItem[]> {
      const tasks = await ctx.db.transaction((tx) =>
        queryTasks(ctx, tx, "t.org_id = ? AND t.state_name IN ('Triage', 'In Progress', 'In Review')", [orgId]),
      );
      const nowMs = ctx.nowMs();
      return tasks
        .map((t) => toItem(t, nowMs))
        .filter((i): i is InboxItem => i !== null)
        .sort(inboxOrder(nowMs));
    },
    async nextInboxItem(orgId: string): Promise<InboxItem | null> {
      return (await api.inboxQueue(orgId))[0] ?? null;
    },
  };
  return api;
}
