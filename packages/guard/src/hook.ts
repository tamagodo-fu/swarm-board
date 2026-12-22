import { contentHash, SwarmBoardError, type Ask, type Store } from "@swarm-board/core";
import { leaveLateNote } from "./late.ts";
import { autonomyStop } from "./autonomy.ts";
import { configWrite, type Installed } from "./config-write.ts";
import { selfApproval, type BoardAddress } from "./self-approval.ts";
import { isOutsideWrite } from "./outside-write.ts";
import { careful } from "./careful.ts";
import { hasPrefix, isHumanHandled, isSlackConnect, recordSlackSend, sentTo, showsWholeCall, slackSendText, DEFAULT_SLACK_PREFIX, slackMessage, type SlackMessage } from "./slack.ts";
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
  /** Where the ledger and the local server are: an agent reaches them only through `sb`'s agent commands. */
  board: BoardAddress;
  /** The installed files an agent may not rewrite. */
  installed: Installed;
  pollMs: number;
  /** How long to wait for the human before giving up (keep below the hook's own `timeout`). */
  timeoutMs: number;
  /** Lease renewal interval while waiting for the human. */
  renewMs: number;
  /** Where to leave a note when giving up, so the runner relays the late answer (null = no note). */
  stateDir: string | null;
  /**
   * Claude Code: its own permissions (~/.claude/settings.json) decide what runs; the guard only holds the sends
   * in the person's name until they allow them, and checks Slack messages (autonomy.ts, slack.ts).
   * False: every outside write waits for the person (Codex, Grok).
   */
  autonomous?: boolean;
  /**
   * tools.json `slack.autoSend: true`: an agent may send internal Slack in the person's name, opening with
   * `slackPrefix`, without asking. Otherwise (the default) a message goes out only after the person approved it in
   * review, and a scheduled one needs their permission.
   */
  slackAutoSend?: boolean;
  /** tools.json `slack.prefix`; default DEFAULT_SLACK_PREFIX. */
  slackPrefix?: string;
  /**
   * PermissionRequest only: resolves when Claude Code ends the hook because its dialog in the pane was settled
   * without it. "refused": the person chose No (or Esc). "closed": the pane or the session went away.
   */
  dismissed?: Promise<Dismissal>;
}

export type Dismissal = "refused" | "closed";

/**
 * Permission modes where a PreToolUse "ask" is known to put the dialog in front of the person (hooks docs, and
 * seen on Claude Code 2.1.332). In any other mode the guard holds the call itself, as before.
 */
const DIALOG_MODES = new Set(["default", "acceptEdits", "auto"]);

/** Hook stdout. `null` = print nothing (the agent's normal flow continues). */
export type HookOutput = Record<string, unknown> | null;

export async function handleHook(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  if (input.hook_event_name === "PostToolUse" || input.hook_event_name === "PostToolUseFailure") {
    await heartbeat(ctx);
    if (input.hook_event_name === "PostToolUse") await recordDraft(input, ctx);
    if (!ctx.autonomous) return null;
    await allowedInPane(input, ctx);
    if (input.hook_event_name === "PostToolUse") await recordSent(input, ctx);
    return null;
  }
  if (input.hook_event_name !== "PreToolUse" && input.hook_event_name !== "PermissionRequest") return null;
  const refused = await refusal(input, ctx);
  if (refused) return deny(input, refused);
  const reviewed = reviewedSlackMessage(input, ctx);
  if (reviewed) return reviewed.draft ? reviewedDraft(input, ctx, reviewed) : reviewedSend(input, ctx, reviewed);
  if (input.hook_event_name === "PermissionRequest") return permissionRequest(input, ctx);
  if (input.tool_name === "AskUserQuestion") return askUserQuestion(input, ctx);
  if (ctx.autonomous) return autonomousPreToolUse(input, ctx);
  if (isOutsideWrite(input.tool_name, input.tool_input)) return outsideWrite(input, ctx);
  return null;
}

const OWN_WORK = (what: string) =>
  `swarm-board: refused: ${what}. Approving and answering are the person's, and an agent does not touch the ledger or the server behind them. To move the task you work on: sb tasks state <EX-8> <state> --reason R (add --said with the person's words for Done or Archived); do not ask the person to move it by hand. Read the board with sb tasks get, and ask the person with sb ask.`;
const UNSEEN_DRAFT = (what: string, task: string) =>
  `swarm-board: ${what} would send a saved draft whose content this call does not carry, so the person cannot approve it by reading it. Do not send it. Leave the draft and submit for review: sb submit ${task} --body - with what the draft says and where it goes. The person sends it.`;

const OWN_FILES = (path: string) =>
  `swarm-board: refused: writing ${path}. The guard, the hook settings, tools.json, connect.json and the judgement rules are the person's. To change swarm-board itself, edit your worktree's copy; otherwise ask the person with sb ask.`;

/** The refusal of a call that takes the person's place or rewrites what holds the agent. Needs no ledger. */
export function selfApprovalRefusal(input: HookInput, board: BoardAddress, installed: Installed): { note: string; reason: string } | null {
  const what = selfApproval(input.tool_name, input.tool_input, board);
  if (what) return { note: `agent の操作を止めた(本人だけの操作): ${what}`, reason: OWN_WORK(what) };
  // Without the folder, only absolute paths can be told apart.
  const cwd = typeof input.cwd === "string" ? input.cwd : "/";
  const path = configWrite(input.tool_name, input.tool_input, cwd, installed);
  return path ? { note: `agent の書き込みを止めた(本人の設定): ${path}`, reason: OWN_FILES(path) } : null;
}

/** A Slack message sent or drafted now, in an org where the person reads every message first (no `slack.autoSend`). */
function reviewedSlackMessage(input: HookInput, ctx: GuardContext): SlackMessage | null {
  if (ctx.slackAutoSend) return null;
  const msg = slackMessage(input.tool_name, input.tool_input);
  return msg && msg.op !== "slack_schedule_message" ? msg : null;
}

/** Saving a draft sends nothing: no agent asks for it, Codex and the others included. */
function reviewedDraft(input: HookInput, ctx: GuardContext, msg: SlackMessage): HookOutput {
  const prefix = ctx.slackPrefix || DEFAULT_SLACK_PREFIX;
  if (hasPrefix(msg.text, prefix)) return deny(input, DRAFT_PREFIX(prefix));
  return input.hook_event_name === "PermissionRequest" ? { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } } : null;
}

const NOT_REVIEWED = (task: string, msg: SlackMessage, prefix: string, connect: boolean) =>
  `swarm-board: a Slack message goes out only after the person approved it in review; no permission is asked here. Save it as a draft (slack_send_message_draft, same channel and thread_ts) written as the person themselves, without the line "${prefix}", then submit for review: sb submit ${task} --body - (the draft and where it goes) --send-kind ${connect ? "slack-external" : "slack-internal"} --send with exactly these lines:\n${slackSendText(msg, connect)}\nIf they approve the send, call slack_send_message again with the same channel, thread_ts and words and nothing else; it runs once. If they give feedback, redo the draft and submit again.`;

/** Runs only the message the person approved in review, once; anything else is refused without asking them. */
async function reviewedSend(input: HookInput, ctx: GuardContext, msg: SlackMessage): Promise<HookOutput> {
  const task = await ctx.store.getTask(ctx.taskId);
  const connect = !!ctx.stateDir && isSlackConnect(ctx.stateDir, msg.channel);
  const approved = !!task?.sendPermitted && task.output?.send?.trim() === slackSendText(msg, connect).trim() && showsWholeCall(input.tool_input ?? {});
  const prefix = ctx.slackPrefix || DEFAULT_SLACK_PREFIX;
  const refused = () => deny(input, NOT_REVIEWED(task?.identifier ?? ctx.taskId, msg, prefix, connect));
  if (!approved) return refused();
  // The dialog's hook runs beside a call PreToolUse has judged: it does not use the permission a second time.
  if (input.hook_event_name === "PermissionRequest") return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
  return (await ctx.store.useSendPermission(ctx.taskId, { agent: ctx.agent, runId: ctx.runId })) ? preToolUseAllow() : refused();
}

/** What is denied outright, with no ask: nothing the person could allow by reading it. */
async function refusal(input: HookInput, ctx: GuardContext): Promise<string | null> {
  const own = selfApprovalRefusal(input, ctx.board, ctx.installed);
  const stop = own ? null : autonomyStop(input.tool_name, input.tool_input);
  if (!own && !stop?.unseenDraft) return null;
  const note = own ? own.note : `下書きの送信を止めた: ${stop!.what}。中身が依頼に載らないので、本人が送る`;
  await ctx.store.comment(ctx.taskId, note, { kind: "agent", name: ctx.agent });
  if (own) return own.reason;
  const task = await ctx.store.getTask(ctx.taskId);
  return UNSEEN_DRAFT(stop!.what, task?.identifier ?? ctx.taskId);
}

export function deny(input: HookInput, reason: string): HookOutput {
  if (input.hook_event_name !== "PermissionRequest") return preToolUseDeny(reason);
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: reason } } };
}

const FINAL = (what: string) => (task: string) =>
  `swarm-board: the person did not allow ${what}. Do not run it. Leave it ready as a draft (a Gmail draft, the exact text and the destination), then submit for review: sb submit ${task} --body - with the draft and where it goes in the output. The task waits in In Review for the person.`;
const NO_PREFIX = (prefix: string) => `swarm-board: a Slack message sent by an agent goes out in the person's name, so it must open with the line "${prefix}". Write the message as:\n${prefix}\n\n<the message>\nand send it again.`;
const SLACK_DRAFT = (prefix: string) => (task: string) =>
  `swarm-board: the person did not allow this Slack send. Do not send or schedule it. Save it as a Slack draft (slack_send_message_draft, same channel and thread_ts) written as the person themselves, without the line "${prefix}", then submit for review: sb submit ${task} --body - with the draft text and where it goes. The task waits in In Review and the person sends it.`;
const DRAFT_PREFIX = (prefix: string) => `swarm-board: the person sends this Slack draft under their own name. Remove the line "${prefix}" (and the blank line after it) and save the draft again.`;
const CONNECT_REASON = "社外の人がいる Slack Connect のチャンネルへの送信";

/** A call that needs the person: what the ledger shows them, and what the agent is told when they say no. */
interface Send {
  what: string;
  payload: Record<string, unknown>;
  refused: (ask: Ask) => string | Promise<string>;
}
type Gate = { deny: string } | { send: Send } | null;

/**
 * Only swarm-board's own flow is checked here; whether a tool may run at all is left to Claude Code's
 * permissions (~/.claude/settings.json). "allow" is returned only for content the person allowed.
 */
function gateOf(input: HookInput, ctx: GuardContext): Gate {
  const stop = autonomyStop(input.tool_name, input.tool_input);
  if (stop) {
    // A command's destination depends on the folder it runs in (which package, which remote).
    const folder = input.tool_name?.startsWith("mcp__") ? {} : { cwd: input.cwd };
    return finalStep(input, ctx, stop.what, FINAL(stop.what), folder);
  }
  const msg = slackMessage(input.tool_name, input.tool_input);
  if (!msg) return null;
  const prefix = ctx.slackPrefix || DEFAULT_SLACK_PREFIX;
  const connect = !!ctx.stateDir && isSlackConnect(ctx.stateDir, msg.channel);
  const what = connect
    ? `a Slack message to a Slack Connect channel (${msg.channel}, people outside the company)`
    : `sending a Slack message (${msg.op}, channel=${msg.channel})`;
  const extra = connect ? { reason: CONNECT_REASON } : {};
  // Without autoSend only a scheduled message gets here: drafts and sends are settled by the review.
  if (!ctx.slackAutoSend) return finalStep(input, ctx, what, SLACK_DRAFT(prefix), extra);
  // The person answers this conversation now: a draft for them is fine, a send needs their approval.
  if (ctx.stateDir && isHumanHandled(ctx.stateDir, msg.channel, msg.threadTs)) {
    return msg.draft ? null : { send: { what, payload: permissionPayload(input), refused: denyMessage } };
  }
  if (!hasPrefix(msg.text, prefix)) return { deny: NO_PREFIX(prefix) };
  return connect && !msg.draft ? finalStep(input, ctx, what, FINAL(what), extra) : null;
}

/** A send in the person's name: runs once they allow this content, else the agent leaves a draft for review. */
function finalStep(input: HookInput, ctx: GuardContext, what: string, draft: (task: string) => string, extra: Record<string, unknown>): Gate {
  const refused = async (ask: Ask) => {
    await ctx.store.comment(ctx.taskId, `送信は許可されなかった: ${what}。下書きを残して In Review に回す`, { kind: "agent", name: ctx.agent });
    const task = await ctx.store.getTask(ctx.taskId);
    const said = ask.answer?.comment ? `\nThe person's comment: ${ask.answer.comment}` : "";
    return `${draft(task?.identifier ?? ctx.taskId)}${said}`;
  };
  return { send: { what, payload: { ...permissionPayload(input), ...extra }, refused } };
}

/**
 * The person is asked in the pane: Claude Code shows its dialog, and the PermissionRequest hook that runs beside
 * it puts the same request on the board. Whichever is answered first settles both.
 */
async function autonomousPreToolUse(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  const gate = gateOf(input, ctx);
  if (!gate) return null;
  if ("deny" in gate) return preToolUseDeny(gate.deny);
  const { what, payload, refused } = gate.send;
  if (!DIALOG_MODES.has(String(input.permission_mode))) return outsideWrite(input, ctx, payload, refused);
  if ((await usePermission(ctx, payload)).ok) return preToolUseAllow();
  const reason = `swarm-board: ${what} はあなたの許可が要ります。ここで答えるか、Inbox か Board のタスクで答えてください`;
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } };
}

/** A tool that ran while its request was still open on the board was allowed in the pane's dialog. */
async function allowedInPane(input: HookInput, ctx: GuardContext): Promise<void> {
  const task = await ctx.store.getTask(ctx.taskId);
  const ran = contentHash(permissionPayload(input));
  const ask = task?.asks.find(
    (a) => a.status === "open" && a.kind === "permission" && a.runId === ctx.runId && contentHash({ tool_name: a.payload.tool_name, tool_input: a.payload.tool_input }) === ran,
  );
  if (ask) await ctx.store.closeAskFromPane(ask.id, "allowed");
}

/** A Slack draft that was saved: what a submission needs to say it is in Slack (core/src/slack-draft.ts). */
async function recordDraft(input: HookInput, ctx: GuardContext): Promise<void> {
  const msg = slackMessage(input.tool_name, input.tool_input);
  // Only an answer that names the draft it made counts: an error or an empty answer records nothing.
  const answer = input.tool_response ?? input.tool_output ?? input.tool_result;
  if (!msg?.draft || (answer as { isError?: unknown } | undefined)?.isError || !/draft_id/.test(JSON.stringify(answer ?? ""))) return;
  await ctx.store.recordSlackDraft(ctx.taskId, { channel: msg.channel, threadTs: msg.threadTs, text: msg.text }, { agent: ctx.agent, runId: ctx.runId });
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

/** An outside write runs only under a permission grant for exactly this content; without one, the person is asked. */
async function outsideWrite(
  input: HookInput,
  ctx: GuardContext,
  payload = permissionPayload(input),
  refused: (ask: Ask) => string | Promise<string> = denyMessage,
): Promise<HookOutput> {
  const granted = await usePermission(ctx, payload);
  if (granted.ok) return preToolUseAllow();
  const answered = await askHuman(input, ctx, "permission", payload);
  if (allowedOnBoard(answered)) return (await usePermission(ctx, payload, answered!.id)).ok ? preToolUseAllow() : preToolUseDeny(TAKEN_BACK);
  // No dialog is up on this path, so an ask closed "from the pane" was not closed by the person: nothing runs.
  if (answered?.answer?.via === "pane") return preToolUseDeny(STILL_WAITING);
  return preToolUseDeny(answered ? await refused(answered) : STILL_WAITING);
}

/**
 * The guard runs a held call only under a permission that still holds when it decides, and records that it used it
 * (the person can take an allow back by moving the task, or undo it, before the guard reads the answer).
 */
const usePermission = (ctx: GuardContext, payload: Record<string, unknown>, askId?: string) =>
  ctx.store.usePermission(ctx.taskId, payload, { agent: ctx.agent, runId: ctx.runId, ...(askId ? { askId } : {}) });

export const TAKEN_BACK =
  "swarm-board: the person allowed this and then took the permission back (they moved the task or undid the answer). Do not run it. Stop here; the person decides what happens next.";

/**
 * The only answer that lets a held call run. Closing an ask as "answered in the pane" takes no proof (a hook
 * input can be made up), so it never counts: in the pane, Claude Code's dialog itself runs the call.
 */
const allowedOnBoard = (ask: Ask | null): boolean => ask?.status === "allowed" && ask.answer?.via !== "pane";

interface Question {
  question: string;
  options?: Array<{ label: string; description?: string }>;
  [k: string]: unknown;
}

function preToolUseAllow(): HookOutput {
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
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
  let gone = false;
  const dismissed = ctx.dismissed?.then(async (how) => {
    gone = true;
    await ctx.store.closeAskFromPane(ask.id, how === "refused" ? "denied" : "canceled");
    return ctx.store.getAsk(ask.id);
  });
  try {
    const waited = waitForAnswer(ctx.store, ask.id, ctx.pollMs, ctx.timeoutMs, () => gone);
    const answered = await (dismissed ? Promise.race([dismissed, waited.then((a) => (gone ? dismissed : a))]) : waited);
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

/**
 * Runs while Claude Code shows its dialog: a decision returned here closes the dialog with the same answer, and
 * giving up (a deny) closes it too, so that nothing typed later into the pane can answer it.
 */
async function permissionRequest(input: HookInput, ctx: GuardContext): Promise<HookOutput> {
  const gate = ctx.autonomous ? gateOf(input, ctx) : null;
  const send = gate && "send" in gate ? gate.send : null;
  // Not a final step and nothing hard to undo: the pane needs no one's permission for it.
  if (ctx.autonomous && !gate && !careful(input.tool_name, input.tool_input, typeof input.cwd === "string" ? input.cwd : undefined)) {
    return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
  }
  const payload = send?.payload ?? permissionPayload(input);
  const allow = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
  if ((await usePermission(ctx, payload)).ok) return allow;
  const answered = await askHuman(input, ctx, "permission", payload);
  // Settled in the pane: the dialog has its answer already. Saying anything here would be a second one, and a
  // closed ask must never turn into an "allow" (closing it is open to whoever can run this hook).
  if (answered?.answer?.via === "pane") return null;
  if (allowedOnBoard(answered)) {
    if ((await usePermission(ctx, payload, answered!.id)).ok) return allow;
    return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: TAKEN_BACK } } };
  }
  const message = answered && send ? await send.refused(answered) : denyMessage(answered);
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message } } };
}

export const STILL_WAITING =
  "swarm-board: the human has not answered yet. Stop here and wait; the answer will be sent to this session when it arrives.";

function denyMessage(ask: Ask | null): string {
  if (!ask) return STILL_WAITING;
  return ask.answer?.comment || `swarm-board: the human ${ask.status} this request.`;
}
