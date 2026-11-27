// The Inbox shows work that moves a Goal first (worker O): Key Result tasks and Urgent ones, then chores,
// then the daily chore bundles. Within each tier the secretary's order stands.
import type { InboxItem, Task } from "@swarm-board/core";
import { LABELS } from "./shape.ts";

const tier = (t: Task) => (t.labels.includes(LABELS.bundle) ? 2 : t.goal || t.priority === 1 ? 0 : 1);

export function goalWorkFirst(order: string[], inbox: InboxItem[]): string[] {
  const byId = new Map(inbox.map((i) => [i.task.identifier, i.task]));
  const rank = (id: string) => (byId.has(id) ? tier(byId.get(id)!) : 1);
  return order.map((id, i) => ({ id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map((x) => x.id);
}
