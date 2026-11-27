// A message for a task whose agent waits on an ask (guard's hook holds it) becomes the answer to that ask:
// text typed into the pane would not be read while the hook waits.
import type { Store, Task } from "@swarm-board/core";

/** Toast for the human when their message went to the waiting ask. */
export const ASK_NOTICE = "止まっていた許可・質問への答えとして渡しました";

/**
 * Answers the task's oldest open ask with the human's text: a permission is denied with the text as the reason
 * (guard gives the agent that reason), a question is answered with the text. Returns the ask id, or null if none is open.
 */
export async function answerOpenAsk(store: Store, task: Task, text: string): Promise<string | null> {
  // The core answers asks only while the task is In Progress.
  if (task.state.name !== "In Progress") return null;
  const ask = task.asks.filter((a) => a.status === "open").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  if (!ask) return null;
  await store.act(task.id, ask.kind === "permission" ? "reject" : "go", { comment: text, askId: ask.id });
  return ask.id;
}
