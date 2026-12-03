// The Inbox shows work that moves an initiative first (worker O): those tasks and Urgent ones, then chores,
// then the daily chore bundles. Within each tier the Chief of Staff's order stands.
import { initiativeKeyOf, type InboxItem, type Initiative, type Task } from "@swarm-board/core";
import { LABELS } from "./shape.ts";

const tier = (t: Task, all: Initiative[]) => (t.labels.includes(LABELS.bundle) ? 2 : initiativeKeyOf(t, all) || t.priority === 1 ? 0 : 1);

export function initiativeWorkFirst(order: string[], inbox: InboxItem[], initiatives: Initiative[]): string[] {
  const byId = new Map(inbox.map((i) => [i.task.identifier, i.task]));
  const rank = (id: string) => (byId.has(id) ? tier(byId.get(id)!, initiatives) : 1);
  return order.map((id, i) => ({ id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map((x) => x.id);
}
