// Slack sent from the person's own account by an agent. Files under <stateDir>/slack/:
// - sent.jsonl: where each message went (the Slack intake links replies to the task with it),
// - human/<key>.json: conversations the person took over (the guard stops sends there without approval),
// - connect.json: Slack Connect channel ids (people outside the company), sent to only with the person's approval.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * With tools.json `slack.autoSend: true`, every Slack message an agent sends opens with one line (`slack.prefix`,
 * else this one), so the reader knows it is not the person typing. By default a message goes out only after the
 * person approved it in review, and a draft must not carry the line (the person may send it themselves).
 */
export const DEFAULT_SLACK_PREFIX = "AIアシスタントによる代理の連絡です";

/** Tools that put a message into Slack (a draft too: the person sends it as it is). */
const MESSAGE_OPS = new Set(["slack_send_message", "slack_schedule_message", "slack_send_message_draft"]);

export interface SlackMessage {
  op: string;
  channel: string;
  threadTs: string | null;
  text: string;
  /** A draft is saved, not sent. */
  draft: boolean;
}

/** The Slack message a tool call carries, or null when it is not one. */
export function slackMessage(toolName: string | undefined, input: Record<string, unknown> | undefined): SlackMessage | null {
  // Codex's app tools are named mcp__codex_apps__slack__<op>: the server is everything between the ends.
  const parts = (toolName ?? "").split("__");
  const op = parts.at(-1)!;
  if (!/slack/i.test(parts.slice(1, -1).join("__")) || !MESSAGE_OPS.has(op)) return null;
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  return {
    op,
    channel: str(input?.channel_id ?? input?.channel),
    threadTs: str(input?.thread_ts) || null,
    text: str(input?.message ?? input?.text),
    draft: op === "slack_send_message_draft",
  };
}

/**
 * How an `sb submit --send` names one Slack message: the person approves these words, and only they go out.
 * `connect`: the channel is shared with other companies, and the person is told so in what they approve.
 */
export const slackSendText = (m: Pick<SlackMessage, "channel" | "threadTs" | "text">, connect = false) =>
  `Slack channel_id=${m.channel}${m.threadTs ? ` thread_ts=${m.threadTs}` : ""}${connect ? " (Slack Connect: 社外の人がいる)" : ""}\n\n${m.text}`;

/**
 * Whether the call posts nothing but what `slackSendText` shows: any other argument (reply_broadcast, blocks) would
 * change what goes out, a second spelling of the channel or the text may be the one the tool reads, and a value that
 * is not a string may be read by the tool in a way this text does not show.
 */
export function showsWholeCall(input: Record<string, unknown>): boolean {
  const twice = (a: string, b: string) => a in input && b in input;
  const known = ["channel_id", "channel", "thread_ts", "message", "text"];
  return !twice("channel_id", "channel") && !twice("message", "text") && Object.entries(input).every(([k, v]) => (known.includes(k) ? v == null || typeof v === "string" : !v));
}

export const hasPrefix = (text: string, prefix: string) => text.trimStart().startsWith(prefix);

export interface SlackSend {
  taskId: string;
  /** The channel the agent named (a user id for a DM). */
  channel: string;
  /** The channel in the message link (the DM's own id), when the reply had a link. */
  linkChannel: string | null;
  threadTs: string | null;
  ts: string | null;
  link: string | null;
  at: string;
  /** The first part of what was sent (the reply judge reads it). */
  text: string;
}

const dir = (stateDir: string) => join(stateDir, "slack");
const LINK = /https:\/\/[A-Za-z0-9.-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})[^\s"'\\)]*/;

/** Where the message went, read from the send tool's result (a message link). */
export function sentTo(response: unknown): { link: string; channel: string; ts: string } | null {
  const text = typeof response === "string" ? response : JSON.stringify(response ?? "");
  const m = LINK.exec(text.replace(/\\\//g, "/"));
  return m ? { link: m[0], channel: m[1]!, ts: `${m[2]}.${m[3]}` } : null;
}

export function recordSlackSend(stateDir: string, send: SlackSend): void {
  mkdirSync(dir(stateDir), { recursive: true });
  appendFileSync(join(dir(stateDir), "sent.jsonl"), `${JSON.stringify(send)}\n`);
}

export function readSlackSends(stateDir: string): SlackSend[] {
  let text: string;
  try {
    text = readFileSync(join(dir(stateDir), "sent.jsonl"), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((l) => {
    try {
      const s = JSON.parse(l) as SlackSend;
      return typeof s.taskId === "string" && typeof s.channel === "string" ? [s] : [];
    } catch {
      return [];
    }
  });
}

/** A DM (D…, or a user id used as the channel) is one conversation; in a channel, a thread is. */
const isDm = (channel: string) => /^[DUW]/.test(channel);
const keyOf = (channel: string, threadTs: string | null) => (isDm(channel) ? `dm-${channel}` : threadTs ? `th-${channel}-${threadTs}` : null);
const safe = (key: string) => key.replace(/[^\w.-]/g, "_");

export interface HumanHandled {
  /** Every id the conversation goes by (the user id and the DM id of a DM). */
  channels: string[];
  threadTs: string | null;
  taskId: string;
  reason: string;
}

/** The person answers this conversation from now on: agents send there only with the person's approval. */
export function markHumanHandled(stateDir: string, mark: HumanHandled): void {
  mkdirSync(join(dir(stateDir), "human"), { recursive: true });
  for (const c of mark.channels) {
    const key = keyOf(c, mark.threadTs);
    if (key) writeFileSync(join(dir(stateDir), "human", `${safe(key)}.json`), JSON.stringify({ ...mark, at: new Date().toISOString() }));
  }
}

export function isHumanHandled(stateDir: string, channel: string, threadTs: string | null): boolean {
  const key = keyOf(channel, threadTs);
  return !!key && existsSync(join(dir(stateDir), "human", `${safe(key)}.json`));
}

/** Channel ids listed as Slack Connect (shared with other companies). */
export function isSlackConnect(stateDir: string, channel: string): boolean {
  try {
    const ids = JSON.parse(readFileSync(join(dir(stateDir), "connect.json"), "utf8")) as unknown;
    return Array.isArray(ids) && ids.includes(channel);
  } catch {
    return false;
  }
}
