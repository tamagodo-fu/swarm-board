// Types what the person said on another machine (cli/src/remote-comments.ts) into the pane of the task's agent here, as
// the server does for what is said on this one.
import { clearRemoteComment, listRemoteComments, type RemoteComment } from "@swarm-board/cli";
import type { Store, Task } from "@swarm-board/core";
import type { Herdr } from "./herdr.ts";
import { SEND_REVOKED_NOTICE } from "./prompt.ts";

/** What becomes of a note now. "wait": the ask that is open may take the words as its answer. */
function next(task: Task | null, note: RemoteComment, here: (task: Task) => boolean): { pane: string } | "wait" | "drop" {
  const run = task?.runs.find((r) => r.status === "running" && r.id === task.lease?.runId);
  // An agent that started later has the words in its first prompt.
  if (!task || !run?.herdrPane || !here(task) || run.startedAt > note.at) return "drop";
  if (task.asks.some((a) => a.status === "open")) return "wait";
  const answered = task.asks.some((a) => a.answeredAt !== null && a.answeredAt >= note.at && [a.answer?.comment, a.answer?.text].includes(note.text));
  return answered ? "drop" : { pane: run.herdrPane };
}

/** Returns the tasks whose agent was told. */
export async function relayRemoteComments(store: Store, herdr: Herdr, stateDir: string, orgId: string, here: (task: Task) => boolean): Promise<string[]> {
  const told: string[] = [];
  const held = new Set<string>(); // a later line does not overtake one that waits
  for (const note of listRemoteComments(stateDir)) {
    const task = await store.getTask(note.taskId);
    if ((task && task.orgId !== orgId) || held.has(note.taskId)) continue;
    const to = next(task, note, here);
    const typed = typeof to === "object" && (await herdr.prompt(to.pane, note.revokedSend ? `${note.text}\n${SEND_REVOKED_NOTICE}` : note.text).then(() => true, () => false));
    if (to === "drop" || typed) clearRemoteComment(stateDir, note.id);
    else held.add(note.taskId);
    if (typed) told.push(task!.identifier);
  }
  return told;
}
