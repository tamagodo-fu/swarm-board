// Thin client for @swarm-board/server.
import type { Goal, HumanAction, InboxItem, Org, OrgMessage, Project, StateName, Task, TaskEvent } from "@swarm-board/core/types";

export interface OrgRow extends Org {
  waiting: number;
}
export interface Summary {
  from: string;
  to: string;
  done: number;
  doneWithoutFeedback: number;
  feedbackRate: number | null;
  handoffs: number;
  projects: Array<{ project: string; goals: string[]; triage: number; inProgress: number; inReview: number; done: number }>;
}

/** The runner's word on a task that waits to start or runs (GET /api/orgs/:org/starts). */
export interface StartRow {
  status: { kind: "started" | "waiting" | "pending" | "blocked"; tab?: string | null; position?: number; reason?: string };
  line: string;
}

export class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) throw new ApiError(data?.error ?? "http", data?.message ?? res.statusText);
  return data as T;
}

const o = (org: string) => `/api/orgs/${encodeURIComponent(org)}`;
const t = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;

export const api = {
  orgs: () => req<OrgRow[]>("GET", "/api/orgs"),
  tasks: (org: string) => req<Task[]>("GET", `${o(org)}/tasks`),
  inbox: (org: string) => req<InboxItem[]>("GET", `${o(org)}/inbox`),
  goals: (org: string) => req<Goal[]>("GET", `${o(org)}/goals`),
  projects: (org: string) => req<Project[]>("GET", `${o(org)}/projects`),
  summary: (org: string) => req<Summary>("GET", `${o(org)}/summary`),
  conversation: (org: string) => req<OrgMessage[]>("GET", `${o(org)}/conversation`),
  task: (id: string) => req<{ task: Task; events: TaskEvent[] }>("GET", t(id)),
  starts: (org: string) => req<Record<string, StartRow>>("GET", `${o(org)}/starts`),
  now: (id: string) => req<Task>("POST", `${t(id)}/now`),
  undo: (org: string) => req<unknown>("POST", `${o(org)}/undo`),
  createTask: (org: string, input: { title: string; url: string; project?: string | null; goal?: string | null; state: "Triage" | "Backlog" }) =>
    req<Task>("POST", `${o(org)}/tasks`, input),
  act: (id: string, action: HumanAction, opts: { comment?: string; option?: number } = {}) => req<Task>("POST", `${t(id)}/act`, { action, ...opts }),
  move: (id: string, to: StateName, comment?: string) => req<Task>("POST", `${t(id)}/move`, { to, comment }),
  later: (id: string, comment?: string) => req<Task>("POST", `${t(id)}/later`, comment ? { comment } : undefined),
  stop: (id: string) => req<Task>("POST", `${t(id)}/stop`),
  setGoal: (id: string, goal: string) => req<Task>("PATCH", t(id), { goal }),
  send: (org: string, to: string, body: string, model?: string) => req<{ delivered: string; notice?: string }>("POST", "/api/messages", { org, to, body, model }),
  stream: (org: string) => new EventSource(`${o(org)}/stream`),
};
