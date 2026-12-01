// Inbox: everything waiting on you in one org, in the order to handle it, one at a time.
import type { InboxItem, InboxKind, Task } from "../types.ts";
import type { Ctx } from "./context.ts";
import { queryTasks } from "./load.ts";

const KIND_ORDER: Record<InboxKind, number> = { ask: 0, definition: 1, review: 2 };
const DAY = 24 * 3600_000;

function toItem(t: Task): InboxItem | null {
  const snoozed = !!t.putOffAt;
  const ask = t.asks.find((a) => a.status === "open");
  if (t.state.name === "In Progress" && ask) return { task: t, kind: "ask", ask, since: ask.createdAt, snoozed };
  if (t.state.name === "In Review" && !t.landing) return { task: t, kind: "review", ask: null, since: t.stateChangedAt, snoozed };
  if (t.state.name === "Triage" && !t.drafting) return { task: t, kind: "definition", ask: null, since: t.stateChangedAt, snoozed };
  return null;
}

/**
 * Order: put-off items (後回し) last, in the order they were put off; before them, due within 24 h or missed in the last 2 days (earliest first),
 * then Urgent, then agent-blocking asks > definitions (no agent starts without the go) > reviews, then priority (none last),
 * then waiting longest.
 */
function compare(nowMs: number) {
  const soon = new Date(nowMs + DAY).toISOString().slice(0, 10);
  const pri = (i: InboxItem) => (i.task.priority === 0 ? 5 : i.task.priority);
  // Due within 24 h, or missed in the last 2 days, goes first. Older misses are leftovers: ranked by importance.
  const stale = new Date(nowMs - 2 * DAY).toISOString().slice(0, 10);
  const due = (i: InboxItem) => (i.task.dueDate && i.task.dueDate <= soon && i.task.dueDate >= stale ? i.task.dueDate : "9999-12-31");
  return (a: InboxItem, b: InboxItem): number =>
    (a.task.putOffAt ?? "").localeCompare(b.task.putOffAt ?? "") ||
    due(a).localeCompare(due(b)) ||
    Number(a.task.priority !== 1) - Number(b.task.priority !== 1) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    pri(a) - pri(b) ||
    a.since.localeCompare(b.since) ||
    a.task.number - b.task.number;
}

export function inboxApi(ctx: Ctx) {
  const api = {
    async inboxQueue(orgId: string): Promise<InboxItem[]> {
      const tasks = await ctx.db.transaction((tx) =>
        queryTasks(ctx, tx, "t.org_id = ? AND t.state_name IN ('Triage', 'In Progress', 'In Review')", [orgId]),
      );
      return tasks
        .map(toItem)
        .filter((i): i is InboxItem => i !== null)
        .sort(compare(ctx.nowMs()));
    },
    async nextInboxItem(orgId: string): Promise<InboxItem | null> {
      return (await api.inboxQueue(orgId))[0] ?? null;
    },
  };
  return api;
}
