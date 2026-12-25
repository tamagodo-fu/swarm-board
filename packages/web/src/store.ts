// Screen state + the operations that write to the ledger. Every write re-reads the ledger afterwards.
import { ALL_ORGS, type HumanAction, type InboxItem, type Initiative, type InitiativeInput, type InitiativePatch, type InitiativeUpdate, type InitiativeUpdateInput, type Project, type StateName, type Task, type TaskEvent } from "@swarm-board/core/types";
import { useSyncExternalStore } from "react";
import { api, ApiError, type ConversationLine, type OrgRow, type Pulse, type StartRow } from "./api.ts";
import { checkMove } from "./board-model.ts";
import { draftWeeks, refOf, type DraftWeek } from "./initiative-model.ts";
import { pushedIn, resumedAt } from "./chat-cards.ts";
import type { Outgoing } from "./chat-model.ts";
import { parseRoute, routeUrl, type Route } from "./route.ts";
import { attention, kindOf, openAsk, type Col } from "./view.ts";

export type View = "queue" | "board" | "initiatives" | "pulse";
export interface LogEntry {
  /** "card": you opened a task from the Inbox (its card goes into the conversation). */
  w: "you" | "chief-of-staff" | "done" | "card";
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
  initiatives: [] as Initiative[],
  /** Update drafts waiting for you. */
  drafts: [] as InitiativeUpdate[],
  /** The initiative open on its own page (its `refOf`; null: the list), and its posted updates. */
  initiative: null as string | null,
  history: [] as InitiativeUpdate[],
  /** Inbox: the week whose report you picked from the list (YYYY-MM-DD). */
  report: null as string | null,
  /** Board and List: only this initiative's tasks (its `refOf`). */
  boardInit: "",
  projects: [] as Project[],
  pulse: null as Pulse | null,
  /** Per task id: started, or where it waits to start (the runner's line). */
  starts: {} as Record<string, StartRow>,
  /** History of the task open in the board peek or the Inbox reading pane. */
  events: new Map<string, TaskEvent[]>(),
  /** Inbox: the decisions you made in this session, one line each. */
  log: [] as LogEntry[],
  /** Inbox: the saved conversation with the Chief of Staff (yours and its replies). */
  conversation: [] as ConversationLine[],
  /** Inbox: your lines to the Chief of Staff on their way to the server (or refused by it). */
  outgoing: [] as Outgoing[],
  /** Inbox: files waiting to go with your next line to the Chief of Staff. */
  attached: [] as File[],
  /** Inbox: the last conversation line already looked at for tasks you cut in with (null: not loaded yet). */
  seenSeq: null as number | null,
  /** Inbox: where this session's chat with the Chief of Staff starts (conversation seq / time), shown under the current item. */
  chatFrom: null as { seq: number; at: string } | null,
  /** Inbox: the one-at-a-time card sits after the conversation lines up to this time (null: above them all). */
  flowAt: null as string | null,
  /** Inbox: the task you picked from the list: the keys act on its card until the flow comes back. */
  picked: null as string | null,
  /** The task open in the board's peek panel. */
  cur: null as string | null,
  boardProj: "",
  boardLayout: "board" as "board" | "list",
  target: "chief-of-staff",
  model: "自動",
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
  syncUrl();
  listeners.forEach((l) => l());
}

// ---- the URL: where the screen is (route.ts), kept in step both ways ----
/** On while the screen follows the URL, and until it first has: the URL is not written back meanwhile. */
let following = true;

/** Every org at once is on screen. */
export const isAll = (): boolean => S.org?.key === ALL_ORGS;
/** The orgs themselves, without the entry for all of them. */
export const ownOrgs = (): OrgRow[] => S.orgs.filter((o) => o.key !== ALL_ORGS);
const keyOf = (orgId: string): string => S.orgs.find((o) => o.id === orgId)!.key;

export const openedInitiative = (): Initiative | undefined => S.initiatives.find((i) => refOf(i.orgId, i.key) === S.initiative);
/** An initiative in the URL: with every org on screen, its org's key comes first. */
const initiativePath = (i: Initiative): string => (isAll() ? `${keyOf(i.orgId)}/${i.key}` : i.key);

const shownRoute = (): Route => ({
  org: S.org?.key,
  view: S.view,
  initiative: S.initiative ? initiativePath(openedInitiative()!) : undefined,
  task: S.cur ? taskById(S.cur)?.identifier : undefined,
});

/** A new page in the browser's history for another view, org or initiative; opening a task only rewrites it. */
function syncUrl(): void {
  if (following || !S.org || typeof location === "undefined") return;
  const url = routeUrl(shownRoute());
  if (url === location.pathname + location.search) return;
  const samePage = url.split("?")[0] === location.pathname || location.pathname === "/";
  history[samePage ? "replaceState" : "pushState"](null, "", url);
}

/** Puts the screen where the URL says: on load, and on the browser's back and forward. Unknown parts are ignored. */
export async function followUrl(r: Route = parseRoute(location.pathname, location.search)): Promise<void> {
  following = true;
  try {
    const org = r.org ? S.orgs.find((o) => o.key.toLowerCase() === r.org!.toLowerCase()) : undefined;
    if (org && org.id !== S.org?.id) {
      resetFor(org);
      await refresh();
    }
    const view = r.view ?? "queue";
    const opened = view === "initiatives" && r.initiative ? S.initiatives.find((i) => initiativePath(i) === r.initiative) : undefined;
    const initiative = opened ? refOf(opened.orgId, opened.key) : null;
    const task = view === "board" && r.task ? S.tasks.find((t) => t.identifier.toLowerCase() === r.task!.toLowerCase()) : undefined;
    const history = await historyOf(opened);
    if (task) S.events.set(task.id, (await api.task(task.id)).events);
    Object.assign(S, { view, initiative, history, cur: task?.id ?? (view === "board" ? null : S.cur) });
  } finally {
    following = false;
  }
  changed();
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
  invalid_transition: "今の状態では、その操作はできません",
  blocked: "待っているタスクが終わっていません",
  nothing_to_undo: "元に戻せる操作はありません",
  cannot_undo: "元に戻せません(agent がすでに動かしたか、送信が始まっています)",
};
export const fail = (e: unknown) => toast(e instanceof ApiError ? (MESSAGES[e.code] ?? e.message) : String(e));

export const taskById = (id: string) => S.tasks.find((t) => t.id === id);
export const currentItem = (): InboxItem | undefined => S.inbox[0];
/** What the keys decide in the Inbox, and the only card that shows them: the one you picked from the list
 * while it waits on you, else the head of the flow; nothing while a weekly report is on screen. */
export function keyedItem(): InboxItem | undefined {
  const picked = S.picked ? taskById(S.picked) : undefined;
  // a picked task an agent has in hand takes no decision, and the keys must not fall through to another card
  if (shownReport() || (picked && ["work", "land"].includes(attention(picked) ?? ""))) return undefined;
  return S.inbox.find((i) => i.task.id === S.picked) ?? currentItem();
}
/** The tasks of the Inbox's list, from the top: what waits on you, what an agent has in hand, what is being sent. */
export const listedTasks = (): Task[] => [
  ...S.inbox.map((i) => i.task),
  ...S.tasks.filter((t) => attention(t) === "work"),
  ...S.tasks.filter((t) => attention(t) === "land"),
];
/** The weekly report on screen in the Inbox: the one you picked, or the newest once no task waits on you. */
export function shownReport(): DraftWeek | undefined {
  const weeks = draftWeeks(S.drafts);
  return weeks.find((w) => w.week === S.report) ?? (S.inbox.length ? undefined : weeks[0]);
}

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
  const [orgs, tasks, inbox, initiatives, drafts, projects, pulse, conversation, starts] = await Promise.all([

    api.orgs(), api.tasks(org.key), api.inbox(org.key), api.initiatives(org.key), api.drafts(org.key), api.projects(org.key), api.pulse(org.key), api.conversation(org.key), api.starts(org.key),
  ]);
  if (S.org?.id !== org.id) return; // switched meanwhile
  const cutIn = S.seenSeq === null ? [] : pushedIn(conversation, S.seenSeq);
  // you asked for the flow again (here, in Slack or in the Chief of Staff's tab): its card, then your line and the answer
  const back = S.seenSeq === null ? null : resumedAt(conversation, S.seenSeq);
  if (back) S.flowAt = back;
  // the flow asked for, or a task you cut in with, takes the keys back from a picked card
  if (back || cutIn.length) S.picked = null;
  S.seenSeq = conversation.at(-1)?.seq ?? 0;
  Object.assign(S, { orgs, tasks, inbox: toHead(cutIn, pinCurrent ? keepCurrent(S.inbox[0], inbox) : inbox), initiatives, drafts, projects, pulse, conversation, starts, org: orgs.find((o) => o.id === org.id) ?? org });
  const open = [S.cur, ...S.log.filter((e) => e.w === "card").map((e) => e.task!)].filter((x): x is string => !!x && !!taskById(x));
  await Promise.all(open.map(async (id) => S.events.set(id, (await api.task(id)).events)));
  if (S.initiative) S.history = await historyOf(openedInitiative());
  changed();
}

/** Loads a task's history before it is shown in a panel. */
export async function loadEvents(id: string): Promise<void> {
  S.events.set(id, (await api.task(id)).events);
  changed();
}

const historyOf = async (i: Pick<Initiative, "orgId" | "key"> | undefined): Promise<InitiativeUpdate[]> => (i ? (await api.initiative(keyOf(i.orgId), i.key)).updates : []);

/** Opens an initiative's page. */
export async function openInitiative(orgId: string, key: string): Promise<void> {
  const history = await historyOf({ orgId, key });
  set({ view: "initiatives", initiative: refOf(orgId, key), history });
}

/** A task picked in the Inbox: its card goes to the end of the conversation (once, however often you pick it). */
export async function showCard(id: string): Promise<void> {
  // the keys move to it at once: the next press may come before its history has loaded
  set({ report: null, picked: id });
  await loadEvents(id);
  const at = new Date().toISOString();
  const seq = S.conversation.at(-1)?.seq ?? 0;
  set({ chatFrom: S.chatFrom ?? { seq, at }, log: [...S.log.filter((e) => e.w !== "card" || e.task !== id), { w: "card", h: "", at, seq, task: id }] });
}

/** Brings the one-at-a-time flow to the end of the conversation (after each decision, or from its button). */
export const resumeFlow = () => set({ flowAt: new Date().toISOString(), picked: null });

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

const SENDING = "承認しました。agent が送ってから完了にします";
// no 「。」: the line under the conversation keeps the whole of it
const SELF_SEND = "承認しました(未送信なので自分で送ってください)";
/** What an approval of an output with a send does: the person's choice, else the org's setting. */
const approvedSend = (t: Task, send?: boolean) => (send ?? t.sendsOnApproval !== false ? SENDING : SELF_SEND);

const GO_DONE: Record<string, (c: boolean, t: Task, send?: boolean) => string> = {
  ask: () => "答えました。続きを進めます",
  rev: (c, t, send) => (c ? (t.output?.to ? "直したら、もう一度レビューに出します(外に出るため)" : "直して完了にします") : t.output?.send ? approvedSend(t, send) : "承認しました。完了"),
  def: (c) => (c ? "コメントを渡しました。定義を直して、もう一度出します" : "定義を承認しました(Todo へ)"),
};

export async function act(t: Task, action: HumanAction, comment = "", option?: number, send?: boolean): Promise<void> {
  const k = kindOf(t);
  const c = comment.trim();
  if (action === "go" && k === "ask" && openAsk(t)?.kind === "question" && option === undefined && !c) return toast("選択肢を選ぶか、コメントで答えてください");
  // an approval of a send does what the screen showed, whatever the setting has become since
  if (send === undefined && k === "rev" && t.output?.send && !c && (action === "go" || action === "done")) send = t.sendsOnApproval !== false;
  const msg =
    action === "archive" ? "アーカイブしました" : action === "done" ? (k === "rev" && t.output?.send ? approvedSend(t) : "完了済みにしました") : action === "reject" ? "棄却しました。次の手は agent が考えます" : GO_DONE[k ?? "def"]!(!!c, t, send);
  const ok = await write(() => api.act(t.id, action, { comment: c || undefined, option, send }), `${msg} · z で元に戻す`);
  const result = msg.replace(/。.*$/, "");
  if (!ok) return;
  logLine("done", `${t.identifier} ${t.title} — ${result}${c ? `(「${c}」)` : ""}`, { task: t.id, haste: action === "go" && HASTE.test(c), result });
  resumeFlow();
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
    Done: from === "In Review" && t.output ? (t.output.send ? approvedSend(t) : "output を承認しました") : "完了にしました",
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

/** The day an On Hold task goes back to Todo; null takes it off. */
export async function setResumeOn(t: Task, day: string | null): Promise<void> {
  if (day === t.resumeOn) return;
  await write(() => api.resumeOn(t.id, day), `${day ? `${day} に Todo へ戻します` : "戻す日を取り消しました"} · z で元に戻す`);
}

/** Adds (or takes off) a task this one waits for. Not undoable: the other button takes it back. */
export async function setBlocker(t: Task, predecessor: Task, remove = false): Promise<void> {
  await write(() => api.block(t.id, predecessor.id, remove), `${predecessor.identifier} を先行${remove ? "から外しました" : "にしました"}`);
}

/** Whether an On Hold task goes back to Todo by itself once its predecessors are finished. */
export async function setResumeAfter(t: Task, wait: boolean): Promise<void> {
  await write(() => api.resumeAfter(t.id, wait), `${wait ? "先行が終わったら Todo へ戻します" : "先行を待って戻す指定を取り消しました"} · z で元に戻す`);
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

export async function later(t: Task, comment = ""): Promise<boolean> {
  if (!(await write(() => api.later(t.id, comment.trim() || undefined)))) return false;
  logLine("chief-of-staff", `「${t.title}」は後回しにして最後尾に回し、優先度を Low に下げました。2 回目の後回しで Backlog に移します。`, { task: t.id, result: "後回しにしました" });
  resumeFlow();
  return true;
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
export const setInitiative = (t: Task, key: string | null) => write(() => api.setInitiative(t.id, key), key ? "Initiative を設定しました" : "Initiative を外しました");

/** Makes an initiative (key null) or changes one. */
export const saveInitiative = (orgId: string, key: string | null, input: InitiativeInput | InitiativePatch) =>
  write(() => (key ? api.updateInitiative(keyOf(orgId), key, input) : api.createInitiative(keyOf(orgId), input as InitiativeInput)), key ? "Initiative を直しました" : "Initiative を作りました");
export const postUpdate = (i: Initiative, input: InitiativeUpdateInput) => write(() => api.postUpdate(keyOf(i.orgId), i.key, input), "更新を投稿しました");
const decided = async (done: Promise<boolean>) => {
  const ok = await done;
  if (ok) resumeFlow();
  return ok;
};
export const approveDraft = (id: string, edits?: Partial<InitiativeUpdateInput>) => decided(write(() => api.approveDraft(id, edits), "承認しました"));
export const rejectDraft = (id: string, comment?: string) => decided(write(() => api.rejectDraft(id, comment), "棄却しました"));
export const approveDrafts = (ids: string[]) =>
  decided(
    write(async () => {
      // one at a time: each approval records what changed since the one before it
      for (const id of ids) await api.approveDraft(id);
    }, `${ids.length} 件を承認しました`),
  );

export async function send(to: string, body: string, label: string): Promise<boolean> {
  if (!S.org) return false;
  const toChiefOfStaff = to === "chief-of-staff";
  let notice: string | undefined;
  try {
    ({ notice } = await api.send(S.org.key, to, body, toChiefOfStaff ? S.model : undefined));
  } catch (e) {
    fail(e);
    return false;
  }
  toast(notice ?? `${label} に送りました`);
  await refresh().catch(fail);
  return true;
}

/** A line to the Chief of Staff: shown at once as yours, saved by the server; the answer comes later in the conversation.
 * Its files go first, under the line's id, so that they are there when the Chief of Staff reads the line. */
export async function sayToChiefOfStaff(body: string, files: File[]): Promise<boolean> {
  if (!S.org) return false;
  const org = S.org.key;
  const line: Outgoing = { body: body || "ファイルを添付しました", at: new Date().toISOString(), failed: false, files };
  set({ outgoing: [...S.outgoing, line], chatFrom: S.chatFrom ?? { seq: S.conversation.at(-1)?.seq ?? 0, at: line.at } });
  try {
    const id = files.length ? crypto.randomUUID() : undefined;
    for (const f of files) await api.uploadChatFile(org, id!, f);
    await api.send(org, "chief-of-staff", body, S.model, id);
  } catch {
    if (S.org?.key === org) set({ outgoing: S.outgoing.map((o) => (o === line ? { ...line, failed: true } : o)) });
    return false;
  }
  await refresh().catch(fail);
  set({ outgoing: S.outgoing.filter((o) => o !== line) });
  return true;
}

export async function createTask(orgId: string, input: { title: string; url: string; project: string | null; initiative: string | null; state: "Triage" | "Backlog" }): Promise<boolean> {
  return write(() => api.createTask(keyOf(orgId), input), `「${input.title}」を追加しました`);
}

export async function switchOrg(id: string): Promise<void> {
  const o = S.orgs.find((x) => x.id === id);
  if (!o) return;
  resetFor(o);
  await refresh();
  toast(`${o.name} に切り替えました`);
}

/** Another org on screen: nothing of the last one's stays. */
function resetFor(o: OrgRow): void {
  Object.assign(S, { org: o, boardProj: "", boardInit: "", initiative: null, history: [], report: null, picked: null, cur: null, target: "chief-of-staff", log: [], outgoing: [], attached: [], chatFrom: null, flowAt: null, seenSeq: null });
}
