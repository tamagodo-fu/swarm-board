import { describe, expect, it } from "vitest";
import { nextOpenAsk, runGuard, workingBoard, type Board } from "./support.ts";

async function leaseExpiry(board: Board): Promise<number> {
  return Date.parse((await board.store.getTask(board.taskId))!.lease!.expiresAt);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("heartbeat from hooks", () => {
  it("renews the lease after every tool call (PostToolUse) and prints nothing", async () => {
    const board = await workingBoard();
    const before = await leaseExpiry(board);
    await pause(30);

    const out = await runGuard(board, ["claude"], {
      hook_event_name: "PostToolUse",
      tool_name: "Read",
      tool_input: { file_path: "/tmp/x" },
      tool_response: {},
    });

    expect(out).toMatchObject({ code: 0, stdout: "" });
    expect(await leaseExpiry(board)).toBeGreaterThan(before);
  });

  it("keeps the lease alive while the agent waits for the human", async () => {
    const board = await workingBoard();
    const hook = runGuard(
      board,
      ["claude"],
      { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "git push --force origin x" } },
      { SWARM_BOARD_GUARD_RENEW_MS: "40" },
    );
    await nextOpenAsk(board);
    const first = await leaseExpiry(board);
    await pause(200);
    expect(await leaseExpiry(board)).toBeGreaterThan(first);
    await board.store.act(board.taskId, "go");
    await hook;
  });
});

describe("hooks of a run that lost the lease", () => {
  it("do not renew the lease of the run that took over", async () => {
    const board = await workingBoard();
    const before = await leaseExpiry(board);
    await pause(30);

    const out = await runGuard(board, ["claude"], { hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: {} }, { SWARM_BOARD_RUN: "an-earlier-run" });

    expect(out).toMatchObject({ code: 0, stdout: "" });
    expect(await leaseExpiry(board)).toBe(before);
  });

  it("are renewed again after the session claimed from its own pane", async () => {
    const board = await workingBoard();
    await board.store.updateRun(board.runId, { herdrPane: "p1" });
    const before = await leaseExpiry(board);
    await pause(30);

    await runGuard(board, ["claude"], { hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: {} }, { SWARM_BOARD_RUN: "an-earlier-run", HERDR_PANE_ID: "p1" });

    expect(await leaseExpiry(board)).toBeGreaterThan(before);
  });
});
