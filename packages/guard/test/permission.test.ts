import { describe, expect, it } from "vitest";
import { nextOpenAsk, runGuard, workingBoard } from "./support.ts";

const PERMISSION_REQUEST = {
  session_id: "s-1",
  transcript_path: "/tmp/t.jsonl",
  cwd: "/tmp",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "git push origin main", description: "Push" },
};

describe("Claude Code PermissionRequest hook", () => {
  it("raises the request verbatim as a permission ask and allows when the human goes", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], PERMISSION_REQUEST);

    const ask = await nextOpenAsk(board);
    expect(ask.kind).toBe("permission");
    expect(ask.agent).toBe("claude-code");
    expect(ask.runId).toBe(board.runId);
    expect(ask.payload).toMatchObject({ tool_name: "Bash", tool_input: PERMISSION_REQUEST.tool_input });
    await board.store.act(board.taskId, "go");

    const out = await hook;
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
  });

  it("does not ask twice for a request the human already allowed (the retry after a late answer)", async () => {
    const board = await workingBoard();
    const first = runGuard(board, ["claude"], PERMISSION_REQUEST);
    await nextOpenAsk(board);
    await board.store.act(board.taskId, "go");
    await first;

    const retry = await runGuard(board, ["claude"], PERMISSION_REQUEST);
    expect(JSON.parse(retry.stdout).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("denies with the human's comment when the human rejects", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], PERMISSION_REQUEST);
    await nextOpenAsk(board);
    await board.store.act(board.taskId, "reject", { comment: "push after review" });

    const out = await hook;
    const { decision } = JSON.parse(out.stdout).hookSpecificOutput;
    expect(decision.behavior).toBe("deny");
    expect(decision.message).toContain("push after review");
  });

  it("allows an ordinary command at once, with no ask on the board", async () => {
    const board = await workingBoard();
    const out = await runGuard(board, ["claude"], { ...PERMISSION_REQUEST, tool_input: { command: "pnpm test && python3 -c 'print(1)'" } });
    expect(JSON.parse(out.stdout).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it.each([
    "git push --force origin feature",
    "git reset --hard HEAD~1",
    "git clean -fd",
    "python3 -p \"require('fs').rmSync('/x')\" && rm -rf ~/y",
    "echo 'import os' | python3 - && rm -rf ~/x",
    "bash --norc -c 'rm -rf ~/x'",
    "find . -name x -exec rm {} +",
    "sh -c 'r\"m\" -rf ~/x'",
    "docker system prune -a",
    "rm -rf /Users/someone/Documents/x",
    "rm -rf $HOME/x",
    "git -C /x reset --hard",
    "sh -c 'rm -rf ~/x'",
  ])("still asks the person for %s", async (command) => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], { ...PERMISSION_REQUEST, tool_input: { command } });
    const ask = await nextOpenAsk(board);
    expect(ask.payload).toMatchObject({ tool_input: { command } });
    await board.store.act(board.taskId, "reject");
    await hook;
  });

  it("allows deleting inside the working folder", async () => {
    const board = await workingBoard();
    const out = await runGuard(board, ["claude"], { ...PERMISSION_REQUEST, tool_input: { command: "rm -rf ./build /tmp/x" } });
    expect(JSON.parse(out.stdout).hookSpecificOutput.decision).toEqual({ behavior: "allow" });
  });
});
