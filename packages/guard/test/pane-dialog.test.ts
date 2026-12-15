// Claude Code asks in the pane (its own dialog) and on the board at once; whichever is answered first settles both.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nextOpenAsk, runGuard, workingBoard, type Board } from "./support.ts";

const BIN = join(import.meta.dirname, "..", "bin", "sb-guard.ts");
const SEND = { channel_id: "C1", message: "本文" };
const call = (hook_event_name: string, extra: Record<string, unknown> = {}) => ({
  session_id: "s-1",
  cwd: "/tmp",
  permission_mode: "auto",
  hook_event_name,
  tool_name: "mcp__claude_ai_Slack__slack_schedule_message",
  tool_input: SEND,
  ...extra,
});
const output = (stdout: string) => (stdout ? JSON.parse(stdout).hookSpecificOutput : null);
const env = (board: Board) => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", SWARM_BOARD_DB: board.dbPath, SWARM_BOARD_TASK: board.taskId, SWARM_BOARD_RUN: board.runId, SWARM_BOARD_GUARD_POLL_MS: "50" });
const askOf = async (board: Board, id: string) => (await board.store.getAsk(id))!;

describe("PreToolUse of a send in a Claude Code pane", () => {
  it.each(["default", "acceptEdits", "auto"])("%s: hands it to the pane's dialog without waiting", async (permission_mode) => {
    const board = await workingBoard();
    const out = output((await runGuard(board, ["claude"], call("PreToolUse", { permission_mode }))).stdout);
    expect(out.permissionDecision).toBe("ask");
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it.each(["bypassPermissions", "dontAsk", undefined])("%s: holds the call itself, since a dialog is not certain", async (permission_mode) => {
    const board = await workingBoard();
    const out = output((await runGuard(board, ["claude"], call("PreToolUse", { permission_mode }), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" })).stdout);
    expect(out.permissionDecision).toBe("deny");
    expect(await board.store.listOpenAsks(board.orgId)).toHaveLength(1);
  });

  it("leaves Codex as it was: it waits on the board", async () => {
    const board = await workingBoard("codex");
    const out = output((await runGuard(board, ["codex"], call("PreToolUse"), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" })).stdout);
    expect(out.permissionDecision).toBe("deny");
  });
});

describe("the request beside the pane's dialog", () => {
  it("answered on the board: the same answer closes the dialog, and a later PreToolUse of it needs no dialog", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], call("PermissionRequest"));
    const ask = await nextOpenAsk(board);
    expect(ask.payload).toEqual({ tool_name: call("x").tool_name, tool_input: SEND });
    await board.store.act(board.taskId, "go", { askId: ask.id });
    expect(output((await hook).stdout).decision).toEqual({ behavior: "allow" });
    expect(output((await runGuard(board, ["claude"], call("PreToolUse"))).stdout).permissionDecision).toBe("allow");
  });

  it("denied on the board: the agent is told to leave a draft", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], call("PermissionRequest"));
    await board.store.act(board.taskId, "reject", { askId: (await nextOpenAsk(board)).id, comment: "明日にして" });
    const { decision } = output((await hook).stdout);
    expect(decision.behavior).toBe("deny");
    expect(decision.message).toContain("slack_send_message_draft");
    expect(decision.message).toContain("明日にして");
  });

  it.each(["PostToolUse", "PostToolUseFailure"])("allowed in the pane (%s): the request leaves the board, with no grant to run it again", async (event) => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], call("PermissionRequest"));
    const ask = await nextOpenAsk(board);
    await runGuard(board, ["claude"], call(event, { tool_response: {} }));
    expect(await askOf(board, ask.id)).toMatchObject({ status: "allowed", answer: { allow: true, via: "pane" } });
    // Closing an ask never turns into a decision: only the person's dialog or their answer on the board does.
    expect((await hook).stdout).toBe("");
    expect(await board.store.listGrants(board.taskId)).toEqual([]);
  });

  it("a made-up PostToolUse cannot let a held call run: only the board's answer does", async () => {
    const board = await workingBoard();
    const held = runGuard(board, ["claude"], call("PreToolUse", { permission_mode: "bypassPermissions" }));
    await nextOpenAsk(board);
    await runGuard(board, ["claude"], call("PostToolUse", { tool_response: {} }));
    expect(output((await held).stdout).permissionDecision).toBe("deny");
  });

  it("is not closed by another call of the same tool", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], call("PermissionRequest"));
    const ask = await nextOpenAsk(board);
    await runGuard(board, ["claude"], call("PostToolUse", { tool_input: { ...SEND, message: "別の本文" }, tool_response: {} }));
    expect((await askOf(board, ask.id)).status).toBe("open");
    await board.store.act(board.taskId, "reject", { askId: ask.id });
    await hook;
  });

  it("refused in the pane (Claude Code ends the hook and goes on): denied on the board", async () => {
    const board = await workingBoard();
    const child = spawn(process.execPath, [BIN, "claude"], { env: env(board) });
    const done = new Promise((r) => child.on("close", r));
    child.stdin.end(JSON.stringify(call("PermissionRequest")));
    const ask = await nextOpenAsk(board);
    child.kill("SIGTERM");
    await done;
    expect(await askOf(board, ask.id)).toMatchObject({ status: "denied", answer: { allow: false, via: "pane" } });
  });

  it("refused in the pane with shells between Claude Code and the hook: still denied", async () => {
    const board = await workingBoard();
    // `; true` keeps each shell alive as the hook's ancestor; the signal ends the shells, not this test process.
    const inner = `'${process.execPath}' '${BIN}' claude; true`;
    const child = spawn("sh", ["-c", `sh -c "${inner}"; true`], { env: env(board), detached: true });
    child.stdin.end(JSON.stringify(call("PermissionRequest")));
    const ask = await nextOpenAsk(board);
    process.kill(-child.pid!, "SIGTERM");
    await expect.poll(async () => (await askOf(board, ask.id)).status, { timeout: 5000 }).toBe("denied");
  });

  it("the pane closes (Claude Code ends the hook and exits): canceled, not answered for the person", async () => {
    const board = await workingBoard();
    // Stands in for Claude Code: the hook's parent, which ends it and is gone.
    const parent = `const c = require("node:child_process").spawn(process.execPath, [${JSON.stringify(BIN)}, "claude"], { stdio: ["pipe", "ignore", "ignore"] });
      c.stdin.end(${JSON.stringify(JSON.stringify(call("PermissionRequest")))});
      process.stdin.once("data", () => { c.kill("SIGTERM"); setTimeout(() => process.exit(0), 100); });`;
    const claude = spawn(process.execPath, ["-e", parent], { env: env(board) });
    const ask = await nextOpenAsk(board);
    claude.stdin.write("close");
    await expect.poll(async () => (await askOf(board, ask.id)).status, { timeout: 5000 }).toBe("canceled");
  });

  it("gives up with a deny, so that the dialog does not stay for later keystrokes", async () => {
    const board = await workingBoard();
    const out = output((await runGuard(board, ["claude"], call("PermissionRequest"), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" })).stdout);
    expect(out.decision.behavior).toBe("deny");
    expect(await board.store.listOpenAsks(board.orgId)).toHaveLength(1);
  });
});
