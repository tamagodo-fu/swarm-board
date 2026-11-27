import { SwarmBoardError, type Ask, type Store } from "@swarm-board/core";
import { leaveLateNote } from "./late.ts";
import { autonomyStop } from "./autonomy.ts";
import { isOutsideWrite } from "./outside-write.ts";
import { hasPrefix, isHumanHandled, isSlackConnect, recordSlackSend, sentTo, DEFAULT_SLACK_PREFIX, slackMessage } from "./slack.ts";
import { waitForAnswer } from "./wait.ts";

/** The JSON a Claude Code / Codex / Grok hook receives on stdin (fields we read). */
export interface HookInput {
  hook_event_name: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  session_id?: string;
  [k: string]: unknown;
}

export interface GuardContext {
  store: Store;
  taskId: string;
  runId: string | null;
  /** HERDR_PANE_ID: lets a session that claimed the task again from its pane keep acting on it. */
  pane?: string | null;
  agent: string;
  pollMs: number;
  /** How long to wait for the human before giving up (keep below the hook's own `timeout`). */
  timeoutMs: number;
  /** Lease renewal interval while waiting for the human. */
  renewMs: number;
  /** Where to leave a note when giving up, so the runner relays the late answer (null = no note). */
  stateDir: string | null;
  /**
   * Claude Code: its own permissions (~/.claude/settings.json) decide what runs; the guard only stops the
   * person's final steps and checks Slack sends (autonomy.ts, slack.ts).
   * False: every outside write waits for the person (Codex, Grok).
   */
  autonomous?: boolean;
  /**
   * tools.json `slack.autoSend: true`: an agent may send internal Slack in the person's name, opening with
   * `slackPrefix`. Otherwise (the default) Slack stops at a draft the person sends under their own name.
   */
  slackAutoSend?: boolean;
  /** tools.json `slack.prefix`; default DEFAULT_SLACK_PREFIX. */
  slackPrefix?: string;
}

/** Hook stdout. `null` = print nothing (the agent's normal flow continues). */
export type HookOutput = Record<string, unknown> | null;

export async function handleHook(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  if (input.hook_event_name === "PostToolUse") {
    await heartbeat(ctx);
    if (ctx.autonomous) await recordSent(input, ctx);
    return null;
  }
  if (input.hook_event_name === "PermissionRequest") return permissionRequest(input, ctx);
  if (input.hook_event_name !== "PreToolUse") return null;
  if (input.tool_name === "AskUserQuestion") return askUserQuestion(input, ctx);
  if (ctx.autonomous) return autonomousPreToolUse(input, ctx);
  if (isOutsideWrite(input.tool_name, input.tool_input)) return outsideWrite(input, ctx);
  return null;
}

const FINAL = (what: string, task: string) =>
  `swarm-board: ${what} is a final step the person takes. Do not run it. Leave it ready as a draft (a Gmail draft, the exact text and the destination), then submit for review: sb submit ${task} --body - with the draft and where it goes in the output. swarm-board does not send it for the person. The task waits in In Review for the person.`;
const NO_PREFIX = (prefix: string) => `swarm-board: a Slack message sent by an agent goes out in the person's name, so it must open with the line "${prefix}". Write the message as:\n${prefix}\n\n<the message>\nand send it again.`;
const SLACK_DRAFT_ONLY = (prefix: string) => (task: string) =>
  `swarm-board: sending Slack is the person's final step for now. Do not send or schedule it. Save it as a Slack draft (slack_send_message_draft, same channel and thread_ts) written as the person themselves, without the line "${prefix}", then submit for review: sb submit ${task} --body - with the draft text and where it goes. The task waits in In Review and the person sends it.`;
const DRAFT_PREFIX = (prefix: string) => `swarm-board: the person sends this Slack draft under their own name. Remove the line "${prefix}" (and the blank line after it) and save the draft again.`;

/**
 * Only swarm-board's own flow is checked here; whether a tool may run at all is left to Claude Code's
 * permissions (~/.claude/settings.json), so this never returns "allow".
 */
async function autonomousPreToolUse(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  const stop = autonomyStop(input.tool_name, input.tool_input);
  if (stop) return finalStep(stop.what, ctx);
  const msg = slackMessage(input.tool_name, input.tool_input);
  if (!msg) return null;
  const prefix = ctx.slackPrefix || DEFAULT_SLACK_PREFIX;
  if (ctx.stateDir && isSlackConnect(ctx.stateDir, msg.channel)) return finalStep(`a Slack message to a Slack Connect channel (${msg.channel}, people outside the company)`, ctx);
  if (!ctx.slackAutoSend) {
    if (msg.draft) return hasPrefix(msg.text, prefix) ? preToolUseDeny(DRAFT_PREFIX(prefix)) : null;
    return finalStep(`sending a Slack message (${msg.op}, channel=${msg.channel})`, ctx, SLACK_DRAFT_ONLY(prefix));
  }
  // The person answers this conversation now: a draft for them is fine, a send needs their approval.
  if (ctx.stateDir && isHumanHandled(ctx.stateDir, msg.channel, msg.threadTs)) return msg.draft ? null : outsideWrite(input, ctx);
  return hasPrefix(msg.text, prefix) ? null : preToolUseDeny(NO_PREFIX(prefix));
}

async function finalStep(what: string, ctx: GuardContext, reason: (task: string) => string = (task) => FINAL(what, task)): Promise<HookOutput> {
  await ctx.store.comment(ctx.taskId, `最後の一手を止めた: ${what}。下書きを残して In Review に回す`, { kind: "agent", name: ctx.agent });
  const task = await ctx.store.getTask(ctx.taskId);
  return preToolUseDeny(reason(task?.identifier ?? ctx.taskId));
}

/** After a Slack send, where it went: kept for the Slack intake (replies) and in the task's history. */
async function recordSent(input: HookInput, ctx: GuardContext): Promise<void> {
  const msg = slackMessage(input.tool_name, input.tool_input);
  if (!msg || msg.draft || !ctx.stateDir) return;
  const to = sentTo(input.tool_response);
  const threadTs = msg.threadTs;
  recordSlackSend(ctx.stateDir, {
    taskId: ctx.taskId,
    channel: msg.channel,
    linkChannel: to?.channel ?? null,
    threadTs,
    ts: to?.ts ?? null,
    link: to?.link ?? null,
    at: new Date().toISOString(),
    text: msg.text.slice(0, 1000),
  });
  const where = `channel=${msg.channel}${threadTs ? ` thread_ts=${threadTs}` : ""}${to ? ` ts=${to.ts}` : ""}`;
  await ctx.store.comment(ctx.taskId, `AI の代理として Slack に送った: ${where}${to ? ` ${to.link}` : ""}`, { kind: "agent", name: ctx.agent });
}

/** An outside write runs only under a permission grant for exactly this content. */
async function outsideWrite(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  const payload = permissionPayload(input);
  const granted = await ctx.store.checkGrant(ctx.taskId, "permission", payload);
  const answered = granted.ok ? null : await askHuman(input, ctx, "permission", payload);
  if (granted.ok || answered?.status === "allowed") {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
  }
  return preToolUseDeny(denyMessage(answered));
}

interface Question {
  question: string;
  options?: Array<{ label: string; description?: string }>;
  [k: string]: unknown;
}

function preToolUseDeny(reason: string): HookOutput {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
}

/** One ask per question, in order. The question object is the ask payload, unchanged. */
async function askUserQuestion(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  const questions = (input.tool_input?.questions ?? []) as Question[];
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const answered = await askHuman(input, ctx, "question", q);
    if (answered?.status !== "answered") return preToolUseDeny(denyMessage(answered));
    answers[q.question] = answerText(answered);
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: { ...input.tool_input, answers },
    },
  };
}

/** The picked label, with the human's comment appended when they wrote both. */
function answerText(ask: Ask): string {
  const { text = "", comment } = ask.answer ?? {};
  return comment && comment !== text ? `${text} — ${comment}` : text;
}

/** Extends the agent's lease. A lease already lost (expired, submitted) is not the hook's problem. */
async function heartbeat(ctx: GuardContext): Promise<void> {
  try {
    await ctx.store.renewLease(ctx.taskId, ctx.agent, undefined, { runId: ctx.runId, pane: ctx.pane });
  } catch (err) {
    if (!(err instanceof SwarmBoardError && err.code === "lease_not_held")) throw err;
  }
}

async function askHuman(input: HookInput, ctx: GuardContext, kind: Ask["kind"], payload: Record<string, unknown>) {
  const ask = await ctx.store.openAsk(ctx.taskId, { agent: ctx.agent, kind, payload, runId: ctx.runId, pane: ctx.pane });
  const timer = setInterval(() => void heartbeat(ctx).catch(() => undefined), ctx.renewMs);
  try {
    const answered = await waitForAnswer(ctx.store, ask.id, ctx.pollMs, ctx.timeoutMs);
    if (!answered && ctx.stateDir) leaveLateNote(ctx.stateDir, { askId: ask.id, taskId: ctx.taskId, runId: ask.runId, event: input.hook_event_name });
    return answered;
  } finally {
    clearInterval(timer);
  }
}

function permissionPayload(input: HookInput): Record<string, unknown> {
  const { tool_name, tool_input } = input;
  return { tool_name, tool_input };
}

async function permissionRequest(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  const payload = permissionPayload(input);
  const granted = await ctx.store.checkGrant(ctx.taskId, "permission", payload);
  const answered = granted.ok ? null : await askHuman(input, ctx, "permission", payload);
  const decision =
    granted.ok || answered?.status === "allowed"
      ? { behavior: "allow" }
      : { behavior: "deny", message: denyMessage(answered) };
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}

export const STILL_WAITING =
  "swarm-board: the human has not answered yet. Stop here and wait; the answer will be sent to this session when it arrives.";

function denyMessage(ask: Ask | null): string {
  if (!ask) return STILL_WAITING;
  return ask.answer?.comment || `swarm-board: the human ${ask.status} this request.`;
}
