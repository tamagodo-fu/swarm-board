// Inbox: everything waiting on you in one org, in the order to handle it, one at a time.
import type { InboxItem, InboxKind, Task } from "../types.ts";
import type { Ctx } from "./context.ts";
import { queryTasks } from "./load.ts";

const KIND_ORDER: Record<InboxKind, number> = { ask: 0, review: 1, definition: 2 };
const DAY = 24 * 3600_000;

function toItem(t: Task, now: string): InboxItem | null {
  const snoozed = !!t.snoozedUntilAt && t.snoozedUntilAt > now;
  const ask = t.asks.find((a) => a.status === "open");
  if (t.state.name === "In Progress" && ask) return { task: t, kind: "ask", ask, since: ask.createdAt, snoozed };
  if (t.state.name === "In Review" && !t.landing) return { task: t, kind: "review", ask: null, since: t.stateChangedAt, snoozed };
  if (t.state.name === "Triage" && !t.drafting) return { task: t, kind: "definition", ask: null, since: t.stateChangedAt, snoozed };
  return null;
}

/**
 * Order: not snoozed before snoozed (snoozed by wake-up time), then due within 24 h or missed in the last 2 days (earliest first),
 * then priority (urgent first, none last), then agent-blocking asks > reviews > definitions, then waiting longest.
 */
function compare(nowMs: number) {
  const soon = new Date(nowMs + DAY).toISOString().slice(0, 10);
  const pri = (i: InboxItem) => (i.task.priority === 0 ? 5 : i.task.priority);
  // Due within 24 h, or missed in the last 2 days, goes first. Older misses are leftovers: ranked by importance.
  const stale = new Date(nowMs - 2 * DAY).toISOString().slice(0, 10);
  const due = (i: InboxItem) => (i.task.dueDate && i.task.dueDate <= soon && i.task.dueDate >= stale ? i.task.dueDate : "9999-12-31");
  return (a: InboxItem, b: InboxItem): number =>
    Number(a.snoozed) - Number(b.snoozed) ||
    (a.snoozed ? a.task.snoozedUntilAt!.localeCompare(b.task.snoozedUntilAt!) : 0) ||
    due(a).localeCompare(due(b)) ||
    pri(a) - pri(b) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    a.since.localeCompare(b.since) ||
    a.task.number - b.task.number;
}

export function inboxApi(ctx: Ctx) {
  const api = {
    async inboxQueue(orgId: string): Promise<InboxItem[]> {
      const tasks = await ctx.db.transaction((tx) =>
        queryTasks(ctx, tx, "t.org_id = ? AND t.state_name IN ('Triage', 'In Progress', 'In Review')", [orgId]),
      );
      const now = ctx.now();
      return tasks
        .map((t) => toItem(t, now))
        .filter((i): i is InboxItem => i !== null)
        .sort(compare(ctx.nowMs()));
    },
    async nextInboxItem(orgId: string): Promise<InboxItem | null> {
      return (await api.inboxQueue(orgId))[0] ?? null;
    },
  };
  return api;
}
