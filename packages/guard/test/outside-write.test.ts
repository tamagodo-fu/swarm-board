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
const SLACK_POST = preToolUse("mcp__claude_ai_Slack__slack_send_message", { channel: "C1", text: "hello" });

describe("unapproved outside writes", () => {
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
