// Where the Chief of Staff sends a message of yours: a comment on a task (typed into its running agent), or a new
// Triage task. The same for `claude -p` (chief-of-staff.ts) and the chat in the herdr tab (chief-of-staff-window.ts).
import { ALL_ORGS, type Org, type Store, type Task } from "@swarm-board/core";
import { isOf } from "./all-orgs.ts";
import { SEND_REVOKED_NOTICE } from "./prompt.ts";

export type Route =
  | { kind: "task"; task: string }
  /** `org`: the key of the org it is filed in, named by the Chief of Staff over every org. */
  | { kind: "new_task"; title: string; project?: string; org?: string }
  | { kind: "none" };

const HUMAN = { kind: "human", name: "you" } as const;

export function parseRoute(r: unknown): Route {
  const x = (r ?? {}) as Record<string, unknown>;
  if (x.kind === "task" && typeof x.task === "string") return { kind: "task", task: x.task };
  if (x.kind === "new_task" && typeof x.title === "string" && x.title.trim()) {
    return { kind: "new_task", title: x.title, ...(typeof x.project === "string" ? { project: x.project } : {}), ...(typeof x.org === "string" ? { org: x.org } : {}) };
  }
  return { kind: "none" };
}

/** A task `sb chief-of-staff dev` or `delegate` filed in this message is that message's task: a new_task route would file it
 * twice. A question it answered already has the message: a route to that task would say it again. */
export function afterActs(route: Route, acts: readonly { command: string; task: string }[]): { route: Route; filed: string | null } {
  const filed = acts.find((a) => a.command === "dev" || a.command === "delegate")?.task ?? null;
  const done =
    (filed !== null && route.kind === "new_task") ||
    (route.kind === "task" && acts.some((a) => a.command === "answer" && a.task === route.task));
  return { route: done ? { kind: "none" } : route, filed };
}

/** The pane of the task's running agent. */
export function runningPane(task: Task): string | null {
  const run = task.runs.find((r) => r.status === "running" && r.herdrPane && r.id === task.lease?.runId);
  return run?.herdrPane ?? null;
}

/** Said after an answer whose new task could not be filed: over every org, the route has to name one. */
export const notFiled = (route: Route, routedTo: string | null): string =>
  route.kind === "new_task" && routedTo === null ? "\n\n(注: どの Org のタスクか決まらないので、起票していません。Org を添えてもう一度送ってください)" : "";

/** Writes the route with your words; returns the identifier of the task they went to (null: nowhere). */
export async function applyRoute(store: Store, org: Org, route: Route, text: string, deliverToTask?: (taskId: string, text: string) => Promise<void>): Promise<string | null> {
  if (route.kind === "task") {
    const task = await store.getTask(route.task);
    if (!task || !isOf(org, task)) return null;
    const said = await store.comment(task.id, text, HUMAN);
    await deliverToTask?.(task.id, said.data.revokedSend ? `${text}\n${SEND_REVOKED_NOTICE}` : text);
    return task.identifier;
  }
  if (route.kind === "new_task") {
    const into = org.key === ALL_ORGS ? (await store.listOrgs()).find((o) => o.key === route.org) : org;
    if (!into) return null;
    const task = await store.createTask(into.id, { title: route.title, description: text, project: route.project ?? null }, HUMAN);
    return task.identifier;
  }
  return null;
}
