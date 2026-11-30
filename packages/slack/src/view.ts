// Block Kit for one inbox item: the same content as the screen's Inbox card, readable inside the DM
// (the board's 127.0.0.1 URL does not open outside the Mac, so the link is only for the overflow).
import type { Ask, InboxItem, Task } from "@swarm-board/core";
import type { Block } from "./client.ts";

/** Longest body kept in the DM (a section holds 3000 characters). */
export const BODY_LIMIT = 2500;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A long text keeps its head and its end: what comes last must not drop out of sight. */
function cut(s: string): { text: string; cut: boolean } {
  if (s.length <= BODY_LIMIT) return { text: s, cut: false };
  const half = BODY_LIMIT / 2;
  return { text: `${s.slice(0, half)}\n… (${s.length - BODY_LIMIT} 文字を省略) …\n${s.slice(-half)}`, cut: true };
}

/** For text next to a code block: a backtick would close or open one, so it is shown as a look-alike. */
const unticked = (s: string) => esc(s).replace(/`/g, "ˋ");

/** Only http(s) links, with Slack's link syntax characters encoded. */
function link(url: string, title: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null;
  const safe = url.replace(/[<>|\s]/g, (c) => encodeURIComponent(c));
  return `<${safe}|${esc(title || url).replace(/\|/g, "｜")}>`;
}

const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });
const context = (text: string): Block => ({ type: "context", elements: [{ type: "mrkdwn", text }] });

function button(text: string, actionId: string, value: string, style?: "primary" | "danger"): Block {
  return { type: "button", text: { type: "plain_text", text }, action_id: actionId, value, ...(style ? { style } : {}) };
}

export const questionOf = (a: Ask) => {
  const p = a.payload;
  const opts = Array.isArray(p.options) ? p.options : [];
  return {
    q: str(p.question) || str(p.q) || str(p.text),
    options: opts.map((o) => ({ label: str((o as { label?: unknown }).label), description: str((o as { description?: unknown }).description) })),
  };
};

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

export const permissionOf = (a: Ask) => {
  const p = a.payload;
  return {
    what: str(p.what) || str(p.tool_name) || str(p.tool) || "コマンドの実行",
    cmd: callText(p),
    why: str(p.reason) || str(p.why) || str(p.description),
  };
};

const agentOf = (t: Task) => t.delegate ?? t.lease?.agent ?? "agent";

/** What the item waits on, in one line (the screen's intro). */
function waitingFor(item: InboxItem): string {
  const t = item.task;
  if (item.kind === "review") {
    if (!t.output) return "レビュー待ちです(output はありません)。";
    return `${agentOf(t)} の output ができました。${t.output.to ? "外に出す前に見てください。" : "レビューしてください。"}`;
  }
  if (item.kind === "ask") return item.ask?.kind === "permission" ? `${agentOf(t)} が許可を待っています。` : `${agentOf(t)} が判断を 1 つ待っています。`;
  return "定義を下書きしました。この定義で進めてよいか見てください。";
}

/** The main text and whether it had to be cut. */
function bodyOf(item: InboxItem): { text: string; cut: boolean } {
  const t = item.task;
  const ask = item.ask;
  if (ask?.kind === "permission") {
    const p = permissionOf(ask);
    const cmd = cut(p.cmd);
    return { text: `*${unticked(p.what)}の許可*\n\`\`\`${unticked(cmd.text)}\`\`\`${p.why ? `\n理由: ${unticked(p.why)}` : ""}`, cut: cmd.cut };
  }
  if (ask) {
    const q = questionOf(ask);
    const lines = q.options.map((o, i) => `${String.fromCharCode(97 + i)}. ${o.label}${o.description ? ` — ${o.description}` : ""}`);
    const body = cut([q.q, ...lines].join("\n"));
    return { text: esc(body.text), cut: body.cut };
  }
  if (item.kind === "review") {
    if (!t.output) return { text: "output はありません", cut: false };
    // What approval sends comes first, so a long body never pushes it off.
    const body = cut([t.output.send ? `承認すると agent が送る: ${t.output.send}` : "", t.output.body].filter(Boolean).join("\n\n"));
    return { text: `${t.output.to ? `*送り先:* ${esc(t.output.to)}\n` : ""}${esc(body.text)}`, cut: body.cut };
  }
  if (!t.definition) return { text: "定義の案はまだありません", cut: false };
  const d = t.definition;
  const body = cut(`終わった状態: ${d.outcome}\n確かめ方: ${d.acceptance.join(" / ")}\n届く形: ${d.deliverableForm}`);
  return { text: `*output の定義*\n${esc(body.text)}`, cut: body.cut };
}

/** A permission the DM had to cut is allowed only on the screen, where all of it shows. */
const cutPermission = (item: InboxItem) => item.ask?.kind === "permission" && bodyOf(item).cut;

function buttons(item: InboxItem, key: string): Block[] {
  const ask = item.ask;
  const later = button("後回し", "sb_later", key);
  if (ask?.kind === "permission") {
    const allow = cutPermission(item) ? [] : [button("許可", "sb_go", key, "primary")];
    return [...allow, button("拒否", "sb_reject", key, "danger"), button("コメントして拒否", "sb_reject_comment", key), later];
  }
  if (ask) {
    const opts = questionOf(ask).options.map((o, i) => button(`${String.fromCharCode(97 + i)}. ${o.label}`.slice(0, 75), `sb_opt_${i}`, key));
    return [...opts, button("コメントで答える", "sb_go_comment", key), button("棄却", "sb_reject", key, "danger"), later];
  }
  return [
    button("進める", "sb_go", key, "primary"),
    button("コメントして進める", "sb_go_comment", key),
    button("棄却", "sb_reject", key, "danger"),
    button("理由をつけて棄却", "sb_reject_comment", key),
    button("完了済み", "sb_done", key),
    button("アーカイブ", "sb_archive", key),
    later,
  ];
}

export function itemMessage(item: InboxItem, key: string, webUrl: string): { text: string; blocks: Block[] } {
  const t = item.task;
  const body = bodyOf(item);
  const links = t.attachments
    .map((a) => link(a.url, a.title))
    .filter((l) => l !== null)
    .join(" · ");
  const open = `<${webUrl}/|画面で開く>`;
  const blocks: Block[] = [
    section(`*${t.identifier}* ${esc(t.title)}`),
    context(esc(waitingFor(item))),
    section(body.text),
    ...(links ? [context(`根拠: ${links}`)] : []),
    ...(body.cut ? [context(`長いので途中を省きました。全文は ${open}(Mac の上でだけ開けます)${cutPermission(item) ? "。許可は画面で全文を見てから" : ""}`)] : []),
    { type: "actions", elements: buttons(item, key) },
  ];
  return { text: `${t.identifier} ${t.title}: ${waitingFor(item)}`, blocks };
}

/** The message after the owner handled it. `undo` adds the 元に戻す button (only on the latest one). */
/** `start`: whether the task started or where it waits (the runner's line), after a go or a send-back. */
export function doneMessage(identifier: string, title: string, label: string, undo: string | null, start: string | null = null): { text: string; blocks: Block[] } {
  const text = `${label}: ${identifier} ${title}${start ? ` · ${start}` : ""}`;
  return {
    text,
    blocks: [
      section(`~${identifier}~ ${esc(title)}\n*${esc(label)}*`),
      ...(start ? [context(esc(start))] : []),
      ...(undo ? [{ type: "actions", elements: [button("元に戻す", "sb_undo", undo)] }] : []),
    ],
  };
}

/** The comment modal (コメントして進める / 棄却 / FB / 答え). */
export function commentModal(title: string, metadata: string): Block {
  return {
    type: "modal",
    callback_id: "sb_comment",
    private_metadata: metadata,
    title: { type: "plain_text", text: title.slice(0, 24) },
    submit: { type: "plain_text", text: "送る" },
    close: { type: "plain_text", text: "やめる" },
    blocks: [
      {
        type: "input",
        block_id: "comment",
        label: { type: "plain_text", text: "コメント" },
        element: { type: "plain_text_input", action_id: "text", multiline: true },
      },
    ],
  };
}

/** The choices for a text the owner wrote in the DM, by the kind of item shown. `id` names the text. */
const CHOICE_LABELS = {
  permission: { sb_cgo: "このコメントで許可", sb_creject: "このコメントで拒否" },
  question: { sb_cgo: "これで答える" },
  other: { sb_cgo: "このコメントで進める", sb_creject: "このコメントで棄却", sb_carchive: "このコメントでアーカイブ" },
} as const;
const STYLES: Record<string, "primary" | "danger"> = { sb_cgo: "primary", sb_creject: "danger" };

const choicesFor = (item: InboxItem): Record<string, string> => {
  if (cutPermission(item)) return { sb_creject: CHOICE_LABELS.permission.sb_creject };
  return item.ask?.kind === "permission" ? CHOICE_LABELS.permission : item.ask ? CHOICE_LABELS.question : CHOICE_LABELS.other;
};

/** What a choice reads for this item ("このコメントで許可" …). */
export const choiceLabel = (item: InboxItem, actionId: string): string => choicesFor(item)[actionId] ?? actionId;

export function choiceMessage(item: InboxItem, said: string, id: string): { text: string; blocks: Block[] } {
  const choices = [
    ...Object.entries(choicesFor(item)).map(([actionId, label]) => button(label, actionId, id, STYLES[actionId])),
    button("Chief of Staff に送る", "sb_csecretary", id),
  ];
  const quote = cut(said).text;
  const text = `「${quote}」をどうしますか(${item.task.identifier} ${item.task.title})`;
  return { text, blocks: [section(esc(text)), { type: "actions", elements: choices }] };
}

/** A plain line in the DM: a note from the bot, or the secretary's reply. */
export function noteMessage(text: string): { text: string; blocks: Block[] } {
  return { text, blocks: [section(esc(cut(text).text))] };
}

/** Appended when the ledger refuses an action (the item stays). */
export function refusedNote(label: string, reason: string): Block {
  return context(`:warning: 「${esc(label)}」はできませんでした: ${esc(reason)}`);
}
