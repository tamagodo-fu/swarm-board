// Mapping the core's Task to what the mock shows. Pure functions only.
import type { Ask, Attention, StateName, Task, TaskEvent } from "@swarm-board/core/types";

export type Col = "define" | "backlog" | "todo" | "doing" | "review" | "done" | "archive";
export type Kind = "ask" | "rev" | "def";

export const COL_OF: Record<StateName, Col> = {
  Triage: "define", Backlog: "backlog", Todo: "todo", "In Progress": "doing", "In Review": "review", Done: "done", Canceled: "archive",
};
export const STATE_OF: Record<Col, StateName> = {
  define: "Triage", backlog: "Backlog", todo: "Todo", doing: "In Progress", review: "In Review", done: "Done", archive: "Canceled",
};
/** The usual next states (core HUMAN_MOVES, mock `allowed`): listed first. A card can still be moved anywhere. */
export const USUAL: Record<Col, Col[]> = {
  define: ["todo", "backlog", "archive"], backlog: ["todo", "archive"], todo: ["backlog", "archive"], doing: ["archive"],
  review: ["done", "doing", "archive"], done: ["todo", "archive"], archive: ["define"],
};

/** Agent text goes into React as text (never as HTML); a link only keeps http(s). */
export const safeUrl = (u: string | undefined): string => (u && /^https?:\/\//.test(u) ? u : "#");

/** An http(s) URL in running text: ASCII only, so it ends at whitespace or the first Japanese character; trailing ASCII punctuation is not part of it. */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'\u0080-\uffff]+/g;
const trimUrl = (u: string) => u.replace(/[).,;:!?\]]+$/, "");

/** Plain parts and links of a written text (description, comments), in order. */
export function splitLinks(text: string): Array<{ text: string; url?: string }> {
  const parts: Array<{ text: string; url?: string }> = [];
  let at = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const url = trimUrl(m[0]);
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ text: url, url });
    at = m.index + url.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** Landing cards sit in the Done column as 送信中 (core report §2). */
export const colOf = (t: Task): Col => (t.landing ? "done" : COL_OF[t.state.name]);
export const openAsk = (t: Task): Ask | undefined => t.asks.find((a) => a.status === "open");

export function attention(t: Task): Attention | null {
  if (t.landing) return "land";
  if (t.state.name === "In Review") return "rev";
  if ((t.state.name === "In Progress" && openAsk(t)) || (t.state.name === "Triage" && !t.drafting)) return "wait";
  if ((t.state.name === "In Progress" && !t.heldByHand) || (t.state.name === "Triage" && t.drafting)) return "work";
  return null;
}
/** How the task is worked, from its labels: the value of `kind=…` ("explore"), and a chore with its type ("chore:share"). */
export const approachesOf = (t: Task): string[] => t.labels.flatMap((l) => (l.startsWith("kind=") ? [l.slice(5)] : l.startsWith("chore:") ? [l] : []));

export function kindOf(t: Task): Kind | null {
  if (t.state.name === "In Progress" && openAsk(t)) return "ask";
  if (t.state.name === "In Review" && !t.landing) return "rev";
  if (t.state.name === "Triage" && !t.drafting) return "def";
  return null;
}

/** On the card and row of an On Hold task with a day: "12/21 に Todo". */
export const resumeLabel = (t: Task): string | null => (t.resumeOn ? `${t.resumeOn.slice(5).replace("-", "/")} に Todo` : null);
/** The predecessors an open task still waits for. */
export const waitLabel = (t: Task): string | null =>
  t.state.type !== "completed" && t.state.type !== "canceled" && t.blockedBy.length ? `${t.blockedBy.join(", ")} 待ち` : null;

export const agentOf =(t: Task): string => t.lease?.agent ?? t.delegate ?? "agent";

// ---- asks: the agent's payload, shown as is ----
export interface QuestionView {
  header: string;
  q: string;
  opts: Array<{ label: string; description: string }>;
  rec: number | null;
  doing: string;
}
export interface PermissionView {
  what: string;
  cmd: string;
  why: string;
  doing: string;
}
const str = (v: unknown): string => (typeof v === "string" ? v : "");
export function questionOf(a: Ask): QuestionView {
  const p = a.payload;
  const opts = Array.isArray(p.options) ? p.options : [];
  return {
    header: str(p.header),
    q: str(p.question) || str(p.q) || str(p.text),
    opts: opts.map((o) => ({ label: str((o as { label?: unknown }).label), description: str((o as { description?: unknown }).description) })),
    rec: typeof p.recommended === "number" ? p.recommended : null,
    doing: str(p.doing),
  };
}
/** Fields a shell tool carries besides the command: not part of what runs. */
const SHELL_EXTRAS = new Set(["command", "description", "timeout", "run_in_background"]);

/** Fields that say where a send goes: always shown first, so a long text cannot push them out of sight. */
const DESTINATIONS = ["to", "cc", "bcc", "recipients", "channel_id", "channel", "thread_ts", "messageId", "draftId"];
const rank = (name: string) => (DESTINATIONS.includes(name) ? DESTINATIONS.indexOf(name) : DESTINATIONS.length);

const code = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
/** Every line terminator as a newline (so it gets indented), and characters that hide or reorder text as codes. */
const visible = (s: string) =>
  s.replace(/\r\n?|[\u000B\u000C\u0085\u2028\u2029]/g, "\n").replace(/[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, code);

/**
 * What a permission is asked for, readable: a command as it is (with its folder), else every field of the call,
 * destinations first and then shortest first, each long text indented under its name.
 */
function callText(p: Record<string, unknown>): string {
  const input = p.tool_input ?? p.input;
  if (!input || typeof input !== "object") return str(p.command) || str(p.cmd) || JSON.stringify(p, null, 2);
  const fields = input as Record<string, unknown>;
  const folder = str(p.cwd) ? `\n(フォルダ: ${visible(str(p.cwd))})` : "";
  if (str(fields.command) && Object.keys(fields).every((k) => SHELL_EXTRAS.has(k))) return `${visible(str(fields.command))}${folder}`;
  const lines = Object.entries(fields)
    // An unusual name is quoted: the agent chooses it, and a line break in it would pose as another field.
    .map(([name, v]) => [/^[\w.-]+$/.test(name) ? name : JSON.stringify(name).replace(/[^\x20-\x7e]/g, code), visible(typeof v === "string" ? v : JSON.stringify(v))] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1].length - b[1].length)
    .map(([name, v]) => (v.includes("\n") ? `${name}:\n  ${v.replace(/\n/g, "\n  ")}` : `${name}: ${v}`));
  return `${lines.join("\n")}${folder}`;
}

export function permissionOf(a: Ask): PermissionView {
  const p = a.payload;
  return {
    what: str(p.what) || str(p.tool_name) || str(p.tool) || "コマンドの実行",
    cmd: callText(p),
    why: str(p.reason) || str(p.why) || str(p.description),
    doing: str(p.doing),
  };
}

// ---- time ----
const pad = (n: number) => String(n).padStart(2, "0");
export const hm = (iso: string): string => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const mdhm = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${hm(iso)}`;
};
export const md = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
export function age(iso: string, now = Date.now()): string {
  const m = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (m < 60) return `${Math.max(m, 0)}m`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h`;
  return md(iso);
}
export const leaseLeftMin = (t: Task, now = Date.now()): number =>
  t.lease ? Math.max(0, Math.round((new Date(t.lease.expiresAt).getTime() - now) / 60000)) : 0;

// ---- history ----
const EVENT_LABEL: Partial<Record<TaskEvent["type"], string>> = {
  created: "作成", updated: "項目を更新", definition_set: "定義を下書きした", state_changed: "状態を変えた",
  approved_definition: "定義を承認", approved_output: "output を承認", feedback: "FB", rejected: "棄却", archived: "アーカイブ", completed_by_human: "完了済みにした",
  restored: "戻した", snoozed: "後回し", unsnoozed: "後回しを解除", claimed: "確保して作業開始", lease_renewed: "確保を延長",
  lease_released: "確保を外した", stopped: "agent を止めた", lease_expired: "心拍が途切れ、確保が切れた", submitted: "output を提出", ask_opened: "あなたに聞いた",
  ask_answered: "答えた", slack_draft_saved: "Slack に下書きを保存", permission_used: "許可を使って実行した", effect_executed: "送信して完了", effect_failed: "送信に失敗", dependency_resolved: "待っていたタスクが終わった",
  handoffs_attached: "判断ルールを渡した", relation_added: "関係を足した", relation_removed: "関係を外した", undo: "元に戻した", imported: "取り込んだ",
};
export const who = (e: TaskEvent): string => (e.actor.kind === "human" ? "あなた" : e.actor.name);
export const eventText = (e: TaskEvent): string => {
  const label = EVENT_LABEL[e.type] ?? e.type;
  if (!e.body) return label;
  return e.type === "comment" ? e.body : `${label}: 「${e.body}」`;
};

/** First line of an agent's final output (cli run-output.ts): "最終出力(提出) · run 0123abcd". */
const RUN_HEAD = /^最終出力\([^)]+\) · run [0-9a-f]{8}$/;

/** First line of what was said in the task's pane (runner pane-talk.ts). */
const PANE_HEAD = /^pane での(発言|返答)$/;

export interface HistoryLine {
  e: TaskEvent;
  text: string;
  /** For an agent's final output: which run; for talk in the pane: that it was said there. Shown next to who. */
  head?: string;
}

/** The history as shown: a decision followed by your comment with the same words says them once (in the comment). */
export function historyLines(events: readonly TaskEvent[]): HistoryLine[] {
  return events.map((e, i) => {
    const next = events[i + 1];
    const repeated = e.type !== "comment" && !!e.body && next?.type === "comment" && next.actor.kind === "human" && next.body === e.body;
    if (repeated) return { e, text: EVENT_LABEL[e.type] ?? e.type };
    const [first = "", ...rest] = e.body.split("\n");
    if (e.type === "comment" && ((e.actor.kind === "agent" && RUN_HEAD.test(first)) || PANE_HEAD.test(first))) return { e, text: rest.join("\n").trim(), head: first };
    return { e, text: eventText(e) };
  });
}

/** What a pane can be set to (runner's pane-model.ts, `sb tasks model` / `sb tasks effort`). */
export const PANE_MODELS = ["sonnet", "opus"];
/** An explore task (label kind=explore) can also run on Fable, and does unless the person picks another. */
export const paneModelsOf = (labels: readonly string[]) => (labels.includes("kind=explore") ? ["fable", ...PANE_MODELS] : PANE_MODELS);
export const PANE_EFFORTS = ["low", "medium", "high", "xhigh"];

/** The latest `<prefix> <value>` line not written by an agent whose value is one of `values`. */
function paneSettingOf(events: TaskEvent[], prefix: string, values: string[]): string | null {
  const line = new RegExp(`^${prefix}[:：]\\s*([a-z]+)\\b`);
  for (const e of [...events].reverse()) {
    if (e.type !== "comment" || e.actor.kind === "agent") continue;
    const value = line.exec(e.body.trim())?.[1];
    if (value && values.includes(value)) return value;
  }
  return null;
}

/** The model of the task's next Claude Code pane. */
export function paneModelOf(events: TaskEvent[], labels: readonly string[]): string {
  const explore = labels.includes("kind=explore");
  // As the runner reads it: on an explore task only the person's line counts.
  const lines = explore ? events.filter((e) => e.actor.kind === "human") : events;
  return paneSettingOf(lines, "pane のモデル", paneModelsOf(labels)) ?? (explore ? "fable" : "sonnet");
}
/** Its effort; null: Claude Code's default. */
export const paneEffortOf = (events: TaskEvent[]): string | null => paneSettingOf(events, "pane の effort", PANE_EFFORTS);

export const PRIO = ["優先度なし", "緊急", "高", "中", "低"];

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

/** A line's day and time in Japan time ("11/26(木)", "13:31"). */
export function whenJst(iso: string): { day: string; time: string } {
  const d = new Date(Date.parse(iso) + 9 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { day: `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WEEK[d.getUTCDay()]})`, time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
}

/** The Inbox keeps the last `recent` lines in view; older ones fold up by Japan day, oldest day first. */
export function splitHistory<T extends { at: string }>(lines: T[], recent: number): { older: { day: string; lines: T[] }[]; recent: T[] } {
  const cut = Math.max(0, lines.length - recent);
  const older: { day: string; lines: T[] }[] = [];
  for (const l of lines.slice(0, cut)) {
    const day = whenJst(l.at).day;
    if (older.at(-1)?.day === day) older.at(-1)!.lines.push(l);
    else older.push({ day, lines: [l] });
  }
  return { older, recent: lines.slice(cut) };
}

/** "13:31" today, "11/25(水) 13:31" on another day (Japan time). */
export function stampJst(iso: string, now = new Date().toISOString()): string {
  const w = whenJst(iso);
  return w.day === whenJst(now).day ? w.time : `${w.day} ${w.time}`;
}

/** The ledger keeps Linear's state name "Canceled"; on screen it is what the action is called: Archived. */
const LABEL: Record<string, string> = { Triage: "Draft", Backlog: "On Hold", Canceled: "Archived" };
/** The board shows Triage as Draft and Backlog as On Hold; the ledger and sb keep the state names. */
export const stateLabel = (name: string) => LABEL[name] ?? name;
