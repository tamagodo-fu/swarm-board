// In Claude Code panes the guard leaves permissions to Claude Code (~/.claude/settings.json). It only holds the
// sends that go out in the person's name (mail, publishing, Slack Connect, scheduled Slack) until the person allows
// that exact content; by default a Slack message goes out only after a review (slack-review.test.ts). With tools.json `slack.autoSend: true`, internal Slack goes without asking,
// but must open with the AI line, and conversations the person took over still ask.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { markHumanHandled, readSlackSends, STILL_WAITING, DEFAULT_SLACK_PREFIX as SLACK_PREFIX } from "../src/index.ts";
import { nextOpenAsk, runGuard, workingBoard, type Board } from "./support.ts";

const pre = (tool_name: string, tool_input: Record<string, unknown>) => ({ session_id: "s-1", hook_event_name: "PreToolUse", tool_name, tool_use_id: "tu-1", tool_input });
const post = (tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown) => ({ session_id: "s-1", hook_event_name: "PostToolUse", tool_name, tool_use_id: "tu-1", tool_input, tool_response });
const bash = (command: string) => pre("Bash", { command });
const SEND = "mcp__claude_ai_Slack__slack_send_message";
const SCHEDULE = "mcp__claude_ai_Slack__slack_schedule_message";
const DRAFT = "mcp__claude_ai_Slack__slack_send_message_draft";
const OK_TEXT = `${SLACK_PREFIX}\n\n来週の 1on1、火曜 15 時はいかがでしょうか。`;

/** tools.json `slack.autoSend: true`, as the runner hands it to the pane. */
const AUTO_SEND = { SWARM_BOARD_SLACK_AUTO_SEND: "1" };

async function setup(paneEnv: Record<string, string> = {}) {
  const board = await workingBoard();
  const stateDir = mkdtempSync(join(tmpdir(), "sb-state-"));
  const guard = (input: unknown, env: Record<string, string> = {}) => runGuard(board, ["claude"], input, { SWARM_BOARD_STATE_DIR: stateDir, ...paneEnv, ...env });
  return { board, stateDir, guard };
}

const decision = (stdout: string) => (stdout ? JSON.parse(stdout).hookSpecificOutput : null);
const comments = async (board: Board) => (await board.store.listEvents(board.taskId)).filter((e) => e.type === "comment").map((e) => e.body);

describe("Claude Code panes: permissions are left to Claude Code", () => {
  it("prints nothing for ordinary work, outside writes, destructive commands or interpreter code", async () => {
    const { board, guard } = await setup();
    for (const input of [
      pre("Edit", { file_path: "/tmp/x", old_string: "a", new_string: "b" }),
      bash("pnpm test"),
      bash("gh pr create --fill"),
      bash("git push origin wk/feature"),
      bash("rm -rf ./dist"),
      bash("git push --force origin wk/feature"),
      bash(`python3 -c "import shutil; shutil.rmtree('x')"`),
      pre("mcp__claude_ai_Google_Calendar__create_event", { summary: "1on1" }),
      pre("mcp__claude_ai_Tracker__delete_task", { task_gid: "1" }),
      pre("mcp__claude_ai_Gmail__create_draft", { to: ["x@example.com"], body: "draft" }),
    ]) {
      const out = await guard(input);
      expect(out, JSON.stringify(input)).toMatchObject({ code: 0, stdout: "" });
    }
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });
});

/** Runs a call that must raise a permission ask, answers it like the person would, and returns both. */
async function answered(board: Board, run: Promise<{ stdout: string }>, action: "go" | "reject", comment?: string) {
  const ask = await nextOpenAsk(board);
  await board.store.act(board.taskId, action, comment ? { comment } : {});
  return { ask, out: decision((await run).stdout) };
}
const WAIT = { SWARM_BOARD_GUARD_TIMEOUT_MS: "5000" };
const connectChannel = (stateDir: string, id: string) => {
  mkdirSync(join(stateDir, "slack"), { recursive: true });
  writeFileSync(join(stateDir, "slack", "connect.json"), JSON.stringify([id]));
};
const MAIL = "mcp__claude_ai_Gmail__send_message";
const mail = (body: string) => pre(MAIL, { to: ["client@example.com"], subject: "見積", body });

describe("Claude Code panes: a send in the person's name waits for their permission", () => {
  it.each([
    ["mail send", mail("本文")],
    ["mail reply", pre("mcp__claude_ai_Gmail__reply", { messageId: "m1", body: "本文" })],
    ["mail forward", pre("mcp__claude_ai_Gmail__forward", { messageId: "m1", to: ["a@example.com"] })],
    ["Slack schedule", pre(SCHEDULE, { channel_id: "C1", message: "本文", post_at: 1 })],
  ])("%s: asks with the tool, destination and text, and runs once allowed", async (_name, input) => {
    const { board, guard } = await setup();
    const { ask, out } = await answered(board, guard(input, WAIT), "go");
    expect(ask).toMatchObject({ kind: "permission", payload: { tool_name: input.tool_name, tool_input: input.tool_input } });
    expect(out).toMatchObject({ permissionDecision: "allow" });
  });

  it.each(["npm publish", "vercel deploy --prod", "git push origin main"])("%s: asks with the command and the folder it runs in", async (command) => {
    const { board, guard } = await setup();
    const { ask, out } = await answered(board, guard({ ...bash(command), cwd: "/work/app" }, WAIT), "go");
    expect(ask.payload).toEqual({ tool_name: "Bash", tool_input: { command }, cwd: "/work/app" });
    expect(out).toMatchObject({ permissionDecision: "allow" });
  });

  it("asks again for the same command in another folder", async () => {
    const { board, guard } = await setup();
    await answered(board, guard({ ...bash("npm publish"), cwd: "/work/app" }, WAIT), "go");
    const { ask } = await answered(board, guard({ ...bash("npm publish"), cwd: "/work/other" }, WAIT), "reject");
    expect(ask.payload).toMatchObject({ cwd: "/work/other" });
  });

  it("covers the same content without asking again, and asks again once the text or the destination changes", async () => {
    const { board, guard } = await setup();
    const first = await answered(board, guard(mail("本文"), WAIT), "go");
    expect(decision((await guard(mail("本文"), WAIT)).stdout)).toMatchObject({ permissionDecision: "allow" });
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);

    for (const changed of [mail("本文を直した"), pre(MAIL, { to: ["other@example.com"], subject: "見積", body: "本文" })]) {
      const { ask, out } = await answered(board, guard(changed, WAIT), "reject");
      expect(ask.id).not.toBe(first.ask.id);
      expect(out).toMatchObject({ permissionDecision: "deny" });
    }
  });

  it("when the person rejects, tells the agent to leave a draft and submit, with their comment", async () => {
    const { board, guard } = await setup();
    const { out } = await answered(board, guard(mail("本文"), WAIT), "reject", "自分で送る");
    expect(out).toMatchObject({ permissionDecision: "deny" });
    expect(out.permissionDecisionReason).toContain("自分で送る");
    expect(out.permissionDecisionReason).toContain("sb submit");
    expect((await comments(board)).join("\n")).toContain("送信は許可されなかった");
  });

  it("a rejected Slack scheduled send is told to save a Slack draft", async () => {
    const { board, stateDir, guard } = await setup();
    const { out } = await answered(board, guard(pre(SCHEDULE, { channel_id: "C1", message: "本文" }), WAIT), "reject");
    expect(out.permissionDecisionReason).toContain("slack_send_message_draft");
    expect(out.permissionDecisionReason).toContain("sb submit");
    expect(readSlackSends(stateDir)).toEqual([]);
  });

  it("denies and leaves the ask open when the person has not answered yet", async () => {
    const { board, guard } = await setup();
    const out = await guard(mail("本文"), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" });
    expect(decision(out.stdout)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: STILL_WAITING });
    expect(await board.store.listOpenAsks(board.orgId)).toHaveLength(1);
  });

  it.each([
    ["by default", {}],
    ["with slack.autoSend", AUTO_SEND],
  ])("a Slack Connect send asks %s, and says people outside the company will read it", async (_name, env) => {
    const { board, stateDir, guard } = await setup(env);
    connectChannel(stateDir, "CEXT1");
    const { ask, out } = await answered(board, guard(pre(SCHEDULE, { channel_id: "CEXT1", message: OK_TEXT }), WAIT), "go");
    expect(ask.payload).toMatchObject({ tool_input: { channel_id: "CEXT1", message: OK_TEXT } });
    expect(String(ask.payload.reason)).toContain("Slack Connect");
    expect(out).toMatchObject({ permissionDecision: "allow" });
  });

  it("with slack.autoSend, a Slack Connect send without the AI line is denied before anyone is asked", async () => {
    const { board, stateDir, guard } = await setup(AUTO_SEND);
    connectChannel(stateDir, "CEXT1");
    const out = await guard(pre(SEND, { channel_id: "CEXT1", message: "本文" }), WAIT);
    expect(decision(out.stdout).permissionDecisionReason).toContain(SLACK_PREFIX);
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("a draft into a Slack Connect channel is only a draft", async () => {
    const { stateDir, guard } = await setup();
    connectChannel(stateDir, "CEXT1");
    expect((await guard(pre(DRAFT, { channel_id: "CEXT1", message: "本文" }))).stdout).toBe("");
  });
});

describe("Claude Code panes: Slack drafts by default", () => {
  it("lets a draft without the AI line through", async () => {
    const { board, guard } = await setup();
    const out = await guard(pre(DRAFT, { channel_id: "C1", message: "来週の 1on1、火曜 15 時はいかがでしょうか。" }));
    expect(out).toMatchObject({ code: 0, stdout: "" });
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("denies a draft that opens with the AI line and tells the agent to remove it", async () => {
    const { guard } = await setup();
    const d = decision((await guard(pre(DRAFT, { channel_id: "C1", message: OK_TEXT }))).stdout);
    expect(d).toMatchObject({ permissionDecision: "deny" });
    expect(d.permissionDecisionReason).toContain(`Remove the line "${SLACK_PREFIX}"`);
  });
});

describe("Claude Code panes: Slack in the person's name (tools.json slack.autoSend: true)", () => {
  it("denies a Slack send, schedule or draft that does not open with the AI line, and says how to write it", async () => {
    const { guard } = await setup(AUTO_SEND);
    for (const tool of [SEND, SCHEDULE, DRAFT]) {
      const out = await guard(pre(tool, { channel_id: "C1", message: "来週の 1on1 どうしましょう", post_at: 1 }));
      const d = decision(out.stdout);
      expect(d, tool).toMatchObject({ permissionDecision: "deny" });
      expect(d.permissionDecisionReason).toContain(SLACK_PREFIX);
    }
  });

  it("takes the org's own opening line (tools.json slack.prefix) instead of the default one", async () => {
    const { guard } = await setup({ ...AUTO_SEND, SWARM_BOARD_SLACK_PREFIX: "Bot からの連絡です" });
    const own = await guard(pre(SEND, { channel_id: "C1", message: "Bot からの連絡です\n\n火曜はいかがでしょうか。" }));
    expect(decision(own.stdout)?.permissionDecision).not.toBe("deny");
    const d = decision((await guard(pre(SEND, { channel_id: "C1", message: OK_TEXT }))).stdout);
    expect(d).toMatchObject({ permissionDecision: "deny" });
    expect(d.permissionDecisionReason).toContain("Bot からの連絡です");
  });

  it("lets an internal Slack send with the opening line through, and records where it went", async () => {
    const { board, stateDir, guard } = await setup(AUTO_SEND);
    const input = { channel_id: "C1", message: OK_TEXT, thread_ts: "1795585675.259709" };
    const out = await guard(pre(SEND, input));
    expect(decision(out.stdout)?.permissionDecision).not.toBe("deny");
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);

    const response = [{ type: "text", text: JSON.stringify({ ok: true, message_link: "https://example.slack.com/archives/C1/p1795585999123456?thread_ts=1795585675.259709" }) }];
    expect((await guard(post(SEND, input, response))).code).toBe(0);

    const [sent] = readSlackSends(stateDir);
    expect(sent).toMatchObject({ taskId: board.taskId, channel: "C1", threadTs: "1795585675.259709", ts: "1795585999.123456" });
    expect((await comments(board)).join("\n")).toMatch(/Slack に送った: channel=C1 thread_ts=1795585675\.259709 ts=1795585999\.123456/);
  });

  it("records a DM sent to a user id under the DM channel the link names", async () => {
    const { board, stateDir, guard } = await setup(AUTO_SEND);
    const input = { channel_id: "U123", message: OK_TEXT };
    await guard(post(SEND, input, { content: "Sent: https://example.slack.com/archives/D9/p1795585999123456" }));
    expect(readSlackSends(stateDir)[0]).toMatchObject({ taskId: board.taskId, channel: "U123", linkChannel: "D9", threadTs: null, ts: "1795585999.123456" });
  });

  it("stops sends into a conversation the person took over until the person allows that exact message", async () => {
    const { board, stateDir, guard } = await setup(AUTO_SEND);
    markHumanHandled(stateDir, { channels: ["C1"], threadTs: "1795585675.259709", taskId: board.taskId, reason: "相手が本人の返事を求めている" });

    const draft = await guard(pre(DRAFT, { channel_id: "C1", thread_ts: "1795585675.259709", message: "下書き: ご指摘ありがとうございます" }));
    expect(decision(draft.stdout)?.permissionDecision).not.toBe("deny");

    const input = pre(SEND, { channel_id: "C1", thread_ts: "1795585675.259709", message: OK_TEXT });
    const hook = guard(input, { SWARM_BOARD_GUARD_TIMEOUT_MS: "5000" });
    const ask = await nextOpenAsk(board);
    expect(ask.payload).toMatchObject({ tool_name: SEND });
    await board.store.act(board.taskId, "reject", { comment: "自分で返す" });
    expect(decision((await hook).stdout)).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: "自分で返す" });

    // Another thread of the same channel is not taken over.
    const other = await guard(pre(SEND, { channel_id: "C1", thread_ts: "1700000000.000001", message: OK_TEXT }));
    expect(decision(other.stdout)?.permissionDecision).not.toBe("deny");
  });

  it("a DM the person took over is stopped whichever id the agent uses for it", async () => {
    const { board, stateDir, guard } = await setup(AUTO_SEND);
    markHumanHandled(stateDir, { channels: ["U123", "D9"], threadTs: null, taskId: board.taskId, reason: "異論" });
    const out = await guard(pre(SEND, { channel_id: "D9", message: OK_TEXT }), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" });
    expect(decision(out.stdout)).toMatchObject({ permissionDecision: "deny" });
    expect(await board.store.listOpenAsks(board.orgId)).toHaveLength(1);
  });

  it("keeps the slack records readable when the file has junk lines", async () => {
    const { stateDir } = await setup();
    mkdirSync(join(stateDir, "slack"), { recursive: true });
    writeFileSync(join(stateDir, "slack", "sent.jsonl"), "not json\n");
    expect(readSlackSends(stateDir)).toEqual([]);
    expect(readFileSync(join(stateDir, "slack", "sent.jsonl"), "utf8")).toBe("not json\n");
  });
});

describe("other agents keep the ask-first behaviour", () => {
  it("a Codex pane still asks before an outside write", async () => {
    const board = await workingBoard("codex");
    const hook = runGuard(board, ["codex"], bash("gh pr create --fill"), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" });
    await nextOpenAsk(board);
    expect(decision((await hook).stdout)).toMatchObject({ permissionDecision: "deny" });
  });
});
