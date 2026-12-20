// Thin client for @swarm-board/server.
import type { HumanAction, InboxItem, Initiative, InitiativeInput, InitiativePatch, InitiativeUpdate, InitiativeUpdateInput, Org, OrgMessage, Project, StateName, Task, TaskEvent } from "@swarm-board/core/types";

export interface OrgRow extends Org {
  waiting: number;
}
export interface Pulse {
  from: string;
  to: string;
  done: number;
  doneWithoutFeedback: number;
  feedbackRate: number | null;
  handoffs: number;
  updates: InitiativeUpdate[];
  completions: Array<{ from: string; done: number }>;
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
const i = (org: string, key: string) => `${o(org)}/initiatives/${encodeURIComponent(key)}`;
const draft = (id: string) => `/api/initiative-drafts/${encodeURIComponent(id)}`;

/** A file the person attached to a task (cli task-files.ts), as the server lists it. */
export interface TaskFileRow {
  name: string;
  title: string;
  size: number;
  addedAt: string;
}

/** A line of the conversation, with the files sent with it. */
export type ConversationLine = OrgMessage & { files?: TaskFileRow[] };

/** The server takes the file as the request body and its name in a header. */
async function upload(url: string, file: File): Promise<TaskFileRow> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "x-file-name": encodeURIComponent(file.name), "content-type": "application/octet-stream" },
    body: file,
  });
  const data = (await res.json().catch(() => null)) as (TaskFileRow & { error?: string; message?: string }) | null;
  if (!res.ok) throw new ApiError(data?.error ?? "http", data?.message ?? res.statusText);
  return data!;
}

const chatFiles = (org: string, message: string) => `/api/orgs/${encodeURIComponent(org)}/chat-files/${encodeURIComponent(message)}`;
export const chatFileUrl = (org: string, message: string, name: string) => `${chatFiles(org, message)}/${encodeURIComponent(name)}`;

export const fileUrl = (id: string, name: string) => `/api/tasks/${encodeURIComponent(id)}/files/${encodeURIComponent(name)}`;

export const api = {
  files: (id: string) => req<TaskFileRow[]>("GET", `/api/tasks/${encodeURIComponent(id)}/files`),
  uploadFile: (id: string, file: File) => upload(`/api/tasks/${encodeURIComponent(id)}/files`, file),
  uploadChatFile: (org: string, message: string, file: File) => upload(chatFiles(org, message), file),
  deleteFile: (id: string, name: string) => req<{ ok: true }>("DELETE", fileUrl(id, name)),
  orgs: () => req<OrgRow[]>("GET", "/api/orgs"),
  tasks: (org: string) => req<Task[]>("GET", `${o(org)}/tasks`),
  inbox: (org: string) => req<InboxItem[]>("GET", `${o(org)}/inbox`),
  initiatives: (org: string) => req<Initiative[]>("GET", `${o(org)}/initiatives`),
  initiative: (org: string, key: string) => req<{ initiative: Initiative; updates: InitiativeUpdate[] }>("GET", i(org, key)),
  createInitiative: (org: string, input: InitiativeInput) => req<Initiative>("POST", `${o(org)}/initiatives`, input),
  updateInitiative: (org: string, key: string, patch: InitiativePatch) => req<Initiative>("PATCH", i(org, key), patch),
  postUpdate: (org: string, key: string, input: InitiativeUpdateInput) => req<InitiativeUpdate>("POST", `${i(org, key)}/updates`, input),
  drafts: (org: string) => req<InitiativeUpdate[]>("GET", `${o(org)}/initiative-drafts`),
  approveDraft: (id: string, edits: Partial<InitiativeUpdateInput> = {}) => req<InitiativeUpdate>("POST", `${draft(id)}/approve`, edits),
  rejectDraft: (id: string, comment?: string) => req<InitiativeUpdate>("POST", `${draft(id)}/reject`, { comment }),
  projects: (org: string) => req<Project[]>("GET", `${o(org)}/projects`),
  pulse: (org: string) => req<Pulse>("GET", `${o(org)}/pulse`),
  conversation: (org: string) => req<ConversationLine[]>("GET", `${o(org)}/conversation`),
  task: (id: string) => req<{ task: Task; events: TaskEvent[] }>("GET", t(id)),
  starts: (org: string) => req<Record<string, StartRow>>("GET", `${o(org)}/starts`),
  now: (id: string) => req<Task>("POST", `${t(id)}/now`),
  undo: (org: string) => req<unknown>("POST", `${o(org)}/undo`),
  createTask: (org: string, input: { title: string; url: string; project?: string | null; initiative?: string | null; state: "Triage" | "Backlog" }) =>
    req<Task>("POST", `${o(org)}/tasks`, input),
  act: (id: string, action: HumanAction, opts: { comment?: string; option?: number; send?: boolean } = {}) => req<Task>("POST", `${t(id)}/act`, { action, ...opts }),
  move: (id: string, to: StateName, comment?: string) => req<Task>("POST", `${t(id)}/move`, { to, comment }),
  resumeOn: (id: string, day: string | null) => req<Task>("POST", `${t(id)}/move`, { to: "Backlog", resumeOn: day }),
  resumeAfter: (id: string, wait: boolean) => req<Task>("POST", `${t(id)}/move`, { to: "Backlog", resumeAfter: wait ? [] : null }),
  block: (id: string, predecessor: string, remove?: boolean) => req<Task>("POST", `${t(id)}/blockers`, { predecessor, remove }),
  later: (id: string, comment?: string) => req<Task>("POST", `${t(id)}/later`, comment ? { comment } : undefined),
  stop: (id: string) => req<Task>("POST", `${t(id)}/stop`),
  setInitiative: (id: string, initiative: string | null) => req<Task>("PATCH", t(id), { initiative }),
  send: (org: string, to: string, body: string, model?: string, id?: string) => req<{ delivered: string; notice?: string }>("POST", "/api/messages", { org, to, body, model, id }),
  stream: (org: string) => new EventSource(`${o(org)}/stream`),
};
