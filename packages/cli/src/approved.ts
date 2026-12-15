import { SwarmBoardError, type Task, type TaskEvent } from "@swarm-board/core";
import { getTask, type OpsContext } from "./ops.ts";

/** The task of a proposal, when the person's latest decision that was not undone is a go and it still stands on it.
 * `sinceGo`: what happened to the task after that go. */
export async function approvedTask(ctx: OpsContext, identifier: string): Promise<{ task: Task; sinceGo: TaskEvent[] }> {
  const task = await getTask(ctx, identifier);
  const events = await ctx.store.listEvents(task.id);
  const undone = new Set(events.flatMap((e) => (e.type === "undo" && e.undoesEventId ? [e.undoesEventId] : [])));
  const decisions = events.filter((e) => e.actor.kind === "human" && !undone.has(e.id) && ["approved_definition", "rejected", "archived", "restored"].includes(e.type));
  const go = decisions.at(-1);
  if (go?.type !== "approved_definition" || task.state.name === "Canceled" || task.state.name === "Triage") {
    throw new SwarmBoardError("invalid_transition", `the person has not approved ${task.identifier}`);
  }
  return { task, sinceGo: events.slice(events.indexOf(go) + 1) };
}
