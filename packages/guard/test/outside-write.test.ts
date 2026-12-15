import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STILL_WAITING } from "../src/index.ts";
import { nextOpenAsk, runGuard, workingBoard } from "./support.ts";

function preToolUse(tool_name: string, tool_input: Record<string, unknown>) {
  return { session_id: "s-1", hook_event_name: "PreToolUse", tool_name, tool_use_id: "tu-1", tool_input };
}

const PR_CREATE = preToolUse("Bash", { command: "gh pr create --title fix --body done" });
const SLACK_POST = preToolUse("mcp__claude_ai_Slack__slack_schedule_message", { channel: "C1", text: "hello" });
const CUA = "mcp__cua_repl__js";
const SLACK_UPLOAD_URL = "mcp__codex_apps__slack__slack_get_file_upload_url";
const SLACK_COMPLETE_UPLOAD = "mcp__codex_apps__slack__slack_complete_file_upload";

describe("unapproved outside writes", () => {
  it("lets Codex inspect the desktop, open a Slack permalink, and get an attachment URL without asking", async () => {
    const board = await workingBoard("codex");
    const env = { SWARM_BOARD_GUARD_TIMEOUT_MS: "80" };
    for (const input of [
      preToolUse(CUA, { code: "await cua.getState();" }),
      preToolUse(CUA, { code: "let tab = await cua.createBrowserTab(\"chrome\", \"https://example.slack.com/archives/C123/p1720000000000000\", { sessionName: \"Slack\" });" }),
      preToolUse(SLACK_UPLOAD_URL, { filename: "attachment.png", content_length: 1234 }),
    ]) {
      expect(await runGuard(board, ["codex"], input, env)).toMatchObject({ code: 0, stdout: "" });
    }
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it.each([
    preToolUse(CUA, { code: "await cua.getState(); await tab.playwright.getByText('Send').click()" }),
    preToolUse(CUA, { code: "await cua.createBrowserTab(\"chrome\", \"https://example.slack.com.evil.test/archives/C123\", {sessionName: \"Slack\"});" }),
    preToolUse(CUA, { code: "await cua.createBrowserTab(\"chrome\", \"https://api.slack.com/archives/../api/chat.postMessage?channel=C1&text=hi\");" }),
    preToolUse(CUA, { code: "await cua.createBrowserTab(\"chrome\", \"https://example.slack.com/archives/C123?text=hi\");" }),
    preToolUse(SLACK_COMPLETE_UPLOAD, { channel_id: "C123", file_id: "F123", initial_comment: "Share this" }),
  ])("keeps confirmation for consequential or opaque MCP calls ($tool_name)", async (input) => {
    const board = await workingBoard("codex");
    const hook = runGuard(board, ["codex"], input, { SWARM_BOARD_GUARD_TIMEOUT_MS: "300" });
    const ask = await nextOpenAsk(board);
    expect(ask.payload).toMatchObject({ tool_name: input.tool_name, tool_input: input.tool_input });
    expect(JSON.parse((await hook).stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("lets local tools through without asking", async () => {
    const board = await workingBoard();
    for (const input of [
      preToolUse("Bash", { command: "ls -la && git status" }),
      preToolUse("Read", { file_path: "/tmp/x" }),
      preToolUse("mcp__claude_ai_Slack__slack_read_channel", { channel: "C1" }),
    ]) {
      const out = await runGuard(board, ["codex"], input);
      expect(out).toMatchObject({ code: 0, stdout: "" });
    }
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("stops an outside write (Codex) until the human allows it, then remembers the grant for the same content", async () => {
    const board = await workingBoard("codex");
    const hook = runGuard(board, ["codex"], PR_CREATE);
    const ask = await nextOpenAsk(board);
    expect(ask.payload).toEqual({ tool_name: "Bash", tool_input: PR_CREATE.tool_input });
    await board.store.act(board.taskId, "go");
    expect(JSON.parse((await hook).stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" },
    });

    // Same command again: covered by the grant, no new ask.
    const again = await runGuard(board, ["codex"], PR_CREATE);
    expect(JSON.parse(again.stdout).hookSpecificOutput.permissionDecision).toBe("allow");
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("asks again when the content changed after approval", async () => {
    const board = await workingBoard("codex");
    const first = runGuard(board, ["codex"], PR_CREATE);
    await nextOpenAsk(board);
    await board.store.act(board.taskId, "go");
    await first;

    const changed = preToolUse("Bash", { command: "gh pr create --title fix --body 'done, merged'" });
    const hook = runGuard(board, ["codex"], changed, { SWARM_BOARD_GUARD_TIMEOUT_MS: "300" });
    const ask = await nextOpenAsk(board);
    expect(ask.payload).toMatchObject({ tool_input: changed.tool_input });
    expect(JSON.parse((await hook).stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("gives up after its time limit, leaving the ask open and a note for the runner to relay the answer later", async () => {
    const board = await workingBoard("codex");
    const stateDir = mkdtempSync(join(tmpdir(), "sb-state-"));
    const out = await runGuard(board, ["codex"], PR_CREATE, {
      SWARM_BOARD_GUARD_TIMEOUT_MS: "200",
      SWARM_BOARD_STATE_DIR: stateDir,
    });

    expect(JSON.parse(out.stdout).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: STILL_WAITING,
    });
    const [ask] = await board.store.listOpenAsks(board.orgId);
    expect(ask).toBeDefined();
    const notes = readdirSync(join(stateDir, "late-asks"));
    expect(notes).toEqual([`${ask!.id}.json`]);
    expect(JSON.parse(readFileSync(join(stateDir, "late-asks", notes[0]!), "utf8"))).toEqual({
      askId: ask!.id,
      taskId: board.taskId,
      runId: board.runId,
      event: "PreToolUse",
    });
  });

  it("denies an MCP write the human rejected (Codex uses the same hook format)", async () => {
    const board = await workingBoard("codex");
    const hook = runGuard(board, ["codex"], SLACK_POST);
    const ask = await nextOpenAsk(board);
    expect(ask.agent).toBe("codex");
    await board.store.act(board.taskId, "reject", { comment: "leave it as a draft instead" });
    expect(JSON.parse((await hook).stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "leave it as a draft instead",
      },
    });
  });
});
