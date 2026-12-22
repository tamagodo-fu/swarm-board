// By default a Slack message goes through review, not through a permission card: the agent saves a draft and submits it,
// and the guard lets exactly the approved message go out, once.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { slackSendText } from "../src/index.ts";
import { runGuard, workingBoard, type Board } from "./support.ts";

const SB = join(import.meta.dirname, "../../cli/src/bin.ts");
const SEND = "mcp__claude_ai_Slack__slack_send_message";
const MESSAGE = { channel_id: "C0123456789", thread_ts: "1712.000100", message: "確認しました。\n木曜に出します。" };
const APPROVABLE = slackSendText({ channel: MESSAGE.channel_id, threadTs: MESSAGE.thread_ts, text: MESSAGE.message });

const call = (tool_input: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  session_id: "s-1", cwd: "/tmp", permission_mode: "auto", hook_event_name: "PreToolUse", tool_name: SEND, tool_use_id: "tu-1", tool_input, ...extra,
});
const decision = (stdout: string) => (stdout ? JSON.parse(stdout).hookSpecificOutput : null);

async function guarded(agent = "claude-code") {
  const board = await workingBoard(agent);
  const env = { SWARM_BOARD_STATE_DIR: mkdtempSync(join(tmpdir(), "sb-state-")), SWARM_BOARD_GUARD_TIMEOUT_MS: "200" };
  const guard = async (input: unknown, extra: Record<string, string> = {}) =>
    decision((await runGuard(board, [agent === "codex" ? "codex" : "claude"], input, { ...env, ...extra })).stdout);
  return { board, guard, stateDir: env.SWARM_BOARD_STATE_DIR };
}

/** The agent submits the message for review, the person decides, and the agent takes the task again to send it. */
async function reviewed(board: Board, agent: string, send: string, approve: { send?: boolean } = {}) {
  await board.store.submitForReview(board.taskId, agent, { output: { body: "下書き", send, sendKind: "slack-internal" }, noSlackDraft: "試験" });
  await board.store.act(board.taskId, "go", approve);
  if (approve.send === false) return;
  const { run } = await board.store.claimTask(board.taskId, { agent });
  board.runId = run.id;
}

const openAsks = (b: Board) => b.store.listOpenAsks(b.orgId);

describe("a Slack send without an approved review", () => {
  it.each(["claude-code", "codex"])("%s: is refused with no permission card, and says to draft and submit", async (agent) => {
    const { board, guard } = await guarded(agent);
    const d = await guard(call(MESSAGE));
    expect(d.permissionDecision).toBe("deny");
    expect(d.permissionDecisionReason).toContain("slack_send_message_draft");
    expect(d.permissionDecisionReason).toContain(`--send`);
    expect(d.permissionDecisionReason).toContain("Slack channel_id=C0123456789 thread_ts=1712.000100");
    expect(await openAsks(board)).toEqual([]);
  });

  it.each([
    ["claude-code", `${SEND}_draft`],
    ["codex", `${SEND}_draft`],
    ["codex", "mcp__codex_apps__slack__slack_send_message_draft"],
  ])("%s %s: saving the draft needs no permission", async (agent, tool_name) => {
    const { board, guard } = await guarded(agent);
    expect(await guard(call(MESSAGE, { tool_name }))).toBeNull();
    expect(await openAsks(board)).toEqual([]);
  });

  it("codex: a draft carrying the AI line is refused, as it is for Claude Code", async () => {
    const { guard } = await guarded("codex");
    const d = await guard(call({ ...MESSAGE, message: "AIアシスタントによる代理の連絡です\n\n本文" }, { tool_name: `${SEND}_draft` }));
    expect(d.permissionDecision).toBe("deny");
  });

  it("codex: a send through its Slack app is held the same way", async () => {
    const { board, guard } = await guarded("codex");
    const d = await guard(call(MESSAGE, { tool_name: "mcp__codex_apps__slack__slack_send_message" }));
    expect(d.permissionDecision).toBe("deny");
    expect(await openAsks(board)).toEqual([]);
  });
});

describe("a Slack send the person approved in review", () => {
  it.each(["claude-code", "codex"])("%s: runs once without asking again", async (agent) => {
    const { board, guard } = await guarded(agent);
    await reviewed(board, agent, APPROVABLE);
    expect((await guard(call(MESSAGE))).permissionDecision).toBe("allow");
    expect((await guard(call(MESSAGE))).permissionDecision).toBe("deny");
    expect(await openAsks(board)).toEqual([]);
  });

  it("holds for words submitted through sb itself, with line breaks, quotes and a dollar sign", async () => {
    const { board, guard } = await guarded();
    const message = '確認しました。\n\n- 木曜に出します "v2" $5 `x`';
    const send = slackSendText({ channel: MESSAGE.channel_id, threadTs: null, text: message });
    execFileSync(process.execPath, [SB, "submit", "EX-1", "--body", "下書き", "--no-slack-draft", "試験", "--send-kind", "slack-internal", "--send", `${send}\n`], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", SWARM_BOARD_DB: board.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_AGENT: "claude-code", SWARM_BOARD_RUN: board.runId, SWARM_BOARD_TASK: board.taskId },
    });
    await board.store.act(board.taskId, "go");
    board.runId = (await board.store.claimTask(board.taskId, { agent: "claude-code" })).run.id;
    expect((await guard(call({ channel_id: MESSAGE.channel_id, message }))).permissionDecision).toBe("allow");
  });

  it("the pane's dialog hook agrees with the call it already let through", async () => {
    const { board, guard } = await guarded();
    await reviewed(board, "claude-code", APPROVABLE);
    await guard(call(MESSAGE));
    const d = await guard(call(MESSAGE, { hook_event_name: "PermissionRequest" }));
    expect(d.decision.behavior).toBe("allow");
    expect(await openAsks(board)).toEqual([]);
  });

  it.each([
    ["other words", { ...MESSAGE, message: "確認しました。" }],
    ["another channel", { ...MESSAGE, channel_id: "C0999999999" }],
    ["the channel instead of the thread", { channel_id: MESSAGE.channel_id, message: MESSAGE.message }],
    ["also posted to the channel", { ...MESSAGE, reply_broadcast: true }],
    ["a second text field", { ...MESSAGE, text: "別の本文" }],
    ["an argument that is not a string", { ...MESSAGE, reply_broadcast: { yes: true } }],
    ["a draft to remove, which the approval does not show", { ...MESSAGE, draft_id: "Dr0123456789" }],
    ["a thread given as a number", { ...MESSAGE, thread_ts: 1712 }],
  ])("%s: refused", async (_what, input) => {
    const { board, guard } = await guarded();
    await reviewed(board, "claude-code", APPROVABLE);
    expect((await guard(call(input))).permissionDecision).toBe("deny");
  });

  it("to a Slack Connect channel: only when the approved text says people outside the company read it", async () => {
    const { board, guard, stateDir } = await guarded();
    mkdirSync(join(stateDir, "slack"), { recursive: true });
    writeFileSync(join(stateDir, "slack", "connect.json"), JSON.stringify([MESSAGE.channel_id]));
    await reviewed(board, "claude-code", APPROVABLE);
    const d = await guard(call(MESSAGE));
    expect(d.permissionDecision).toBe("deny");
    expect(d.permissionDecisionReason).toContain("社外の人がいる");
    expect(d.permissionDecisionReason).toContain("--send-kind slack-external");

    const marked = slackSendText({ channel: MESSAGE.channel_id, threadTs: MESSAGE.thread_ts, text: MESSAGE.message }, true);
    await reviewed(board, "claude-code", marked);
    expect((await guard(call(MESSAGE))).permissionDecision).toBe("allow");
  });

  it("approved to send themselves: the agent may not send", async () => {
    const { board, guard } = await guarded();
    await reviewed(board, "claude-code", APPROVABLE, { send: false });
    expect((await guard(call(MESSAGE))).permissionDecision).toBe("deny");
  });

  it("a comment after the approval takes the send back", async () => {
    const { board, guard } = await guarded();
    await reviewed(board, "claude-code", APPROVABLE);
    await board.store.comment(board.taskId, "待って、直したい", { kind: "human", name: "you" });
    expect((await guard(call(MESSAGE))).permissionDecision).toBe("deny");
  });
});

describe("an org that lets agents send Slack themselves", () => {
  it("is not changed", async () => {
    const { board, guard } = await guarded();
    expect(await guard(call({ ...MESSAGE, message: "AIアシスタントによる代理の連絡です\n\n本文" }), { SWARM_BOARD_SLACK_AUTO_SEND: "1" })).toBeNull();
    expect(await openAsks(board)).toEqual([]);
  });
});

describe("a saved draft is the evidence a submission needs", () => {
  const submit = (board: Board) => board.store.submitForReview(board.taskId, "claude-code", { output: { body: "返信する", send: APPROVABLE, sendKind: "slack-internal" } });
  const saved = (extra: Record<string, unknown> = {}) => call(MESSAGE, { hook_event_name: "PostToolUse", tool_name: `${SEND}_draft`, tool_response: [{ type: "text", text: '{"draft_id":"Dr1"}' }], ...extra });

  it.each(["claude-code", "codex"])("%s: the guard records the draft it saw saved", async (agent) => {
    const { board, guard } = await guarded(agent);
    await guard(saved());
    const t = await board.store.submitForReview(board.taskId, agent, { output: { body: "返信する", send: APPROVABLE, sendKind: "slack-internal" } });
    expect(t.output!.slackDraft).toMatchObject({ state: "saved", channel: MESSAGE.channel_id });
  });

  it("records nothing for a draft that failed", async () => {
    const { board, guard } = await guarded();
    await guard(saved({ tool_response: { isError: true } }));
    await guard(saved({ hook_event_name: "PostToolUseFailure" }));
    for (const tool_response of ["", undefined, "execution_failed: channel_not_found"]) await guard(saved({ tool_response }));
    await expect(submit(board)).rejects.toThrow(/slack_send_message_draft/);
  });
});
