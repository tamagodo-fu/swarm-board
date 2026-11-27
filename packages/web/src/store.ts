// Screen state + the operations that write to the ledger. Every write re-reads the ledger afterwards.
import type { Goal, HumanAction, InboxItem, OrgMessage, Project, StateName, Task, TaskEvent } from "@swarm-board/core/types";
import { useSyncExternalStore } from "react";
import { api, ApiError, type OrgRow, type StartRow, type Summary } from "./api.ts";
import { checkMove } from "./board-model.ts";
import { pushedIn } from "./chat-cards.ts";
import type { Outgoing } from "./chat-model.ts";
import { kindOf, openAsk, type Col } from "./view.ts";

export type View = "queue" | "board" | "goals" | "summary";
export interface LogEntry {
  /** "card": you opened a task from the Inbox (its card goes into the conversation). */
  w: "you" | "sec" | "done" | "card";
  h: string;
  /** When it happened (ISO), to place it among the saved conversation lines. */
  at: string;
  /** The task you moved on: the line shows whether it started or where it waits. */
  task?: string;
  /** Your go comment asked for haste: the line offers 「今すぐ」 (one click, never on its own). */
  haste?: boolean;
  /** What became of the task (a card in the conversation turns into this). */
  result?: string;
  /** The conversation as far as it went then: the result belongs to the cards of the lines before it. */
  seq: number;
}

/** Words in a comment that ask for haste. */
export const HASTE = /急ぎ|至急|今すぐ|すぐに|早急|asap/i;

export const S = {
  orgs: [] as OrgRow[],
  org: null as OrgRow | null,
  view: "queue" as View,
  tasks: [] as Task[],
  inbox: [] as InboxItem[],
  goals: [] as Goal[],
  projects: [] as Project[],
  summary: null as Summary | null,
  /** Per task id: started, or where it waits to start (the runner's line). */
  starts: {} as Record<string, StartRow>,
  /** History of the task open in the board peek or the Inbox reading pane. */
  events: new Map<string, TaskEvent[]>(),
  /** Inbox: the decisions you made in this session, one line each. */
  log: [] as LogEntry[],
  /** Inbox: the saved conversation with the secretary (yours and its replies). */
  conversation: [] as OrgMessage[],
  /** Inbox: your lines to the secretary on their way to the server (or refused by it). */
  outgoing: [] as Outgoing[],
  /** Inbox: the last conversation line already looked at for tasks you cut in with (null: not loaded yet). */
  seenSeq: null as number | null,
  /** Inbox: where this session's chat with the secretary starts (conversation seq / time), shown under the current item. */
  chatFrom: null as { seq: number; at: string } | null,
  /** The task open in the board's peek panel. */
  cur: null as string | null,
  boardProj: "",
  boardLayout: "board" as "board" | "list",
  target: "sec",
  model: "Fable 5.2",
  live: false,
  helpOpen: false,
  /** Light / dark; "system" follows the OS. */
  mode: savedMode(),
};

const MODE_KEY = "swarm-board.theme";
function savedMode(): "system" | "light" | "dark" {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return m === "light" || m === "dark" ? m : "system";
  } catch {
    return "system"; // storage unavailable: follow the OS
  }
}
export function toggleMode(): void {
  const dark = S.mode === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : S.mode === "dark";
  set({ mode: dark ? "light" : "dark" });
  try {
    localStorage.setItem(MODE_KEY, S.mode);
  } catch {
    // ignore
  }
}

// ---- subscription: components re-render on every change ----
let version = 0;
const listeners = new Set<() => void>();
export function changed(): void {
  version++;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
/** Re-renders the caller whenever the screen state changes. */
export const useStore = () => useSyncExternalStore(subscribe, () => version);

export function set(patch: Partial<typeof S>): void {
  Object.assign(S, patch);
  changed();
}
/** Adds a line that lives only in this session (your decisions, lines sent straight to a task). */
export function logLine(w: LogEntry["w"], h: string, about: Pick<LogEntry, "task" | "haste" | "result"> = {}): void {
  S.log = [...S.log, { w, h, at: new Date().toISOString(), seq: S.conversation.at(-1)?.seq ?? 0, ...about }];
  changed();
}

// ---- toasts: shown by the app through Astryx's toast ----
const toastListeners = new Set<(m: string) => void>();
export const onToast = (l: (m: string) => void) => (toastListeners.add(l), () => void toastListeners.delete(l));
export const toast = (m: string) => toastListeners.forEach((l) => l(m));

const MESSAGES: Record<string, string> = {
  missing_goal: "Goal が未設定です。タスクを開いて Goal を 1 つ選んでください",
  invalid_transition: "今の状態では、その操作はできません",
  blocked: "待っているタスクが終わっていません",
  nothing_to_undo: "元に戻せる操作はありません",
  cannot_undo: "元に戻せません(agent がすでに動かしたか、送信が始まっています)",
};
export const fail = (e: unknown) => toast(e instanceof ApiError ? (MESSAGES[e.code] ?? e.message) : String(e));

export const taskById = (id: string) => S.tasks.find((t) => t.id === id);
export const currentItem = (): InboxItem | undefined => S.inbox[0];

export async function loadOrgs(): Promise<void> {
  S.orgs = await api.orgs();
  S.org = S.orgs.find((o) => o.id === S.org?.id) ?? S.orgs[0] ?? null;
}

const same = (a: InboxItem, b: InboxItem) => a.task.id === b.task.id && a.kind === b.kind && a.ask?.id === b.ask?.id;

/** The item on screen stays first while it still waits on you (and is not snoozed): a new arrival never replaces it. */
function keepCurrent(prev: InboxItem | undefined, next: InboxItem[]): InboxItem[] {
  const i = prev ? next.findIndex((x) => same(x, prev) && !x.snoozed) : -1;
  return i <= 0 ? next : [next[i]!, ...next.slice(0, i), ...next.slice(i + 1)];
}

/** The first of these tasks that waits on you goes to the head of the flow. */
function toHead(ids: string[], inbox: InboxItem[]): InboxItem[] {
  const i = ids.map((id) => inbox.findIndex((x) => x.task.identifier === id && !x.snoozed)).find((n) => n >= 0) ?? 0;
  return i <= 0 ? inbox : [inbox[i]!, ...inbox.slice(0, i), ...inbox.slice(i + 1)];
}

/** Off while undoing: what z brings back is the item you just decided, so it takes its place again. */
let pinCurrent = true;

export async function refresh(): Promise<void> {
  const org = S.org;
  if (!org) return changed();
  const [orgs, tasks, inbox, goals, projects, summary, conversation, starts] = await Promise.all([
    api.orgs(), api.tasks(org.key), api.inbox(org.key), api.goals(org.key), api.projects(org.key), api.summary(org.key), api.conversation(org.key), api.starts(org.key),
  ]);
  if (S.org?.id !== org.id) return; // switched meanwhile
  const cutIn = S.seenSeq === null ? [] : pushedIn(conversation, S.seenSeq);
  S.seenSeq = conversation.at(-1)?.seq ?? 0;
  Object.assign(S, { orgs, tasks, inbox: toHead(cutIn, pinCurrent ? keepCurrent(S.inbox[0], inbox) : inbox), goals, projects, summary, conversation, starts, org: orgs.find((o) => o.id === org.id) ?? org });
  const open = [S.cur, ...S.log.filter((e) => e.w === "card").map((e) => e.task!)].filter((x): x is string => !!x && !!taskById(x));
  await Promise.all(open.map(async (id) => S.events.set(id, (await api.task(id)).events)));
  changed();
}

/** Loads a task's history before it is shown in a panel. */
export async function loadEvents(id: string): Promise<void> {
  S.events.set(id, (await api.task(id)).events);
  changed();
}

/** A task picked in the Inbox: its card goes to the end of the conversation (once, however often you pick it). */
export async function showCard(id: string): Promise<void> {
  await loadEvents(id);
  const at = new Date().toISOString();
  const seq = S.conversation.at(-1)?.seq ?? 0;
  set({ chatFrom: S.chatFrom ?? { seq, at }, log: [...S.log.filter((e) => e.w !== "card" || e.task !== id), { w: "card", h: "", at, seq, task: id }] });
}

/** `done` is the toast; a function reads it after `run`, when the server's answer says what happened. */
async function write(run: () => Promise<unknown>, done?: string | (() => string)): Promise<boolean> {
  try {
    await run();
  } catch (e) {
    fail(e);
    return false;
  }
  if (done) toast(typeof done === "function" ? done() : done);
  await refresh();
  return true;
}

const GO_DONE: Record<string, (c: boolean, t: Task) => string> = {
  ask: () => "答えました。続きを進めます",
  rev: (c, t) => (c ? (t.output?.to ? "直したら、もう一度レビューに出します(外に出るため)" : "直して完了にします") : "承認しました。完了"),
  def: (c) => (c ? "コメントを残して進めました(Todo へ)" : "定義を承認しました(Todo へ)"),
};

export async function act(t: Task, action: HumanAction, comment = "", option?: number): Promise<void> {
  const k = kindOf(t);
  const c = comment.trim();
  if (action === "go" && k === "ask" && openAsk(t)?.kind === "question" && option === undefined && !c) return toast("選択肢を選ぶか、コメントで答えてください");
  const msg =
    action === "archive" ? "アーカイブしました" : action === "done" ? "完了済みにしました" : action === "reject" ? "棄却しました。次の手は agent が考えます" : GO_DONE[k ?? "def"]!(!!c, t);
  const ok = await write(() => api.act(t.id, action, { comment: c || undefined, option }), `${msg} · z で元に戻す`);
  const result = msg.replace(/。.*$/, "");
  if (ok) logLine("done", `${t.identifier} ${t.title} — ${result}${c ? `(「${c}」)` : ""}`, { task: t.id, haste: action === "go" && HASTE.test(c), result });
}

/** What a move did, in the words of the toast. `t` is the task before it. */
function moveDone(t: Task, to: StateName): string {
  const from = t.state.name;
  const msg: Record<StateName, string> = {
    Todo:
      from === "Done" ? "完了を取り消して Todo に戻しました"
      : from === "Triage" && t.definition ? "定義を承認 → Todo に入りました。空き枠ができ次第 runner が起動します"
      : "Todo に入りました。空き枠ができ次第 runner が起動します",
    Backlog: "Backlog に置きました(今は動かさない)",
    Done: from === "In Review" && t.output ? "output を承認しました" : "完了にしました",
    "In Progress": from === "In Review" ? "差し戻しました → agent が直します" : "In Progress に置きました。agent は起こしません(起こすには Todo へ)",
    "In Review": "In Review に置きました",
    Canceled: "アーカイブしました",
    Triage: "戻しました",
  };
  return t.lease && to !== "In Progress" ? `${msg[to]}。agent は止めました` : msg[to];
}

export async function move(t: Task, to: StateName, comment?: string): Promise<void> {
  const msg = moveDone(t, to);
  const ok = await write(() => api.move(t.id, to, comment), `${msg} · z で元に戻す`);
  const result = msg.replace(/。.*$/, "");
  if (ok && (to === "Todo" || to === "In Progress")) logLine("done", `${t.identifier} ${t.title} — ${result}`, { task: t.id, result });
}

/** A drop on a lane or a pick in the state menu. */
export async function moveTo(t: Task, to: Col): Promise<void> {
  const m = checkMove(t, to);
  if (m.kind === "move") await move(t, m.to);
}

export async function undo(): Promise<void> {
  if (!S.org) return;
  pinCurrent = false;
  const ok = await write(() => api.undo(S.org!.key), "元に戻しました").finally(() => (pinCurrent = true));
  const i = S.log.findLastIndex((e) => e.w !== "card");
  if (ok && (S.log[i]?.w === "done" || S.log[i]?.result)) set({ log: S.log.filter((_, n) => n !== i) });
}

export async function later(t: Task, comment = ""): Promise<void> {
  if (await write(() => api.later(t.id, comment.trim() || undefined))) logLine("sec", `「${t.title}」は後回しにし、優先度を Low に下げました。2 回目の後回しで Backlog に移します。`, { task: t.id, result: "後回しにしました" });
}

/** 今すぐ進める: 「今すぐ」 and Urgent, so the runner starts it first on its next tick. */
export const startNow = (t: Task) => write(() => api.now(t.id), "今すぐ進めます。次の確認で最初に起動します");
export const stop = (t: Task) => write(() => api.stop(t.id), "止めました。Todo に戻しました");
/** The person's choice of model or effort for the task's next Claude Code pane, as a line in its history
 * (a running pane is not told: typing `/model` or `/effort` there would change your own default). */
export async function setPane(t: Task, setting: "model" | "effort", value: string): Promise<boolean> {
  if (!S.org) return false;
  const line = setting === "model" ? `pane のモデル: ${value}` : `pane の effort: ${value}`;
  return write(() => api.send(S.org!.key, t.id, line), `次の pane を ${setting === "model" ? value : `effort ${value}`} で起こします`);
}
export const setGoal = (t: Task, goal: string) => write(() => api.setGoal(t.id, goal), "Goal を設定しました");

export async function send(to: string, body: string, label: string): Promise<boolean> {
  if (!S.org) return false;
  const sec = to === "sec";
  let notice: string | undefined;
  return write(
    async () => ({ notice } = await api.send(S.org!.key, sec ? "secretary" : to, body, sec ? S.model : undefined)),
    () => notice ?? `${label} に送りました`,
  );
}

/** A line to the secretary: shown at once as yours, saved by the server; the answer comes later in the conversation. */
export async function sayToSecretary(body: string): Promise<void> {
  if (!S.org) return;
  const line: Outgoing = { body, at: new Date().toISOString(), failed: false };
  set({ outgoing: [...S.outgoing, line], chatFrom: S.chatFrom ?? { seq: S.conversation.at(-1)?.seq ?? 0, at: line.at } });
  try {
    await api.send(S.org.key, "secretary", body, S.model);
  } catch {
    return set({ outgoing: S.outgoing.map((o) => (o === line ? { ...line, failed: true } : o)) });
  }
  await refresh();
  set({ outgoing: S.outgoing.filter((o) => o !== line) });
}

export async function createTask(input: { title: string; url: string; project: string | null; goal: string | null; state: "Triage" | "Backlog" }): Promise<boolean> {
  if (!S.org) return false;
  return write(() => api.createTask(S.org!.key, input), `「${input.title}」を追加しました`);
}

export async function switchOrg(id: string): Promise<void> {
  const o = S.orgs.find((x) => x.id === id);
  if (!o) return;
  Object.assign(S, { org: o, boardProj: "", cur: null, target: "sec", log: [], outgoing: [], chatFrom: null, seenSeq: null });
  await refresh();
  toast(`${o.name} に切り替えました`);
}
