// The guard lets a held call run only while the person's permission for it still holds, and records that it ran.
import { describe, expect, it } from "vitest";
import { nextOpenAsk, runGuard, workingBoard, type Board } from "./support.ts";

const PUSH = { session_id: "s-1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "tu-1", tool_input: { command: "gh pr create --title fix --body done" } };
const PERMISSION_REQUEST = { ...PUSH, hook_event_name: "PermissionRequest", cwd: "/tmp", permission_mode: "default", tool_input: { command: "git push origin main" } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const decisionOf = (stdout: string) => {
  const out = JSON.parse(stdout).hookSpecificOutput;
  return out.permissionDecision ?? out.decision.behavior;
};
const used = async (b: Board) => (await b.store.listEvents(b.taskId)).filter((e) => e.type === "permission_used");

/** Allow, then take it back with Done, between two reads of a slow-polling guard. */
async function allowThenDone(board: Board, hook: Promise<{ stdout: string }>) {
  await nextOpenAsk(board);
  await sleep(300); // the guard has read the ask once, still open
  await board.store.act(board.taskId, "go");
  await board.store.move(board.taskId, "Done");
  return hook;
}

describe("a permission taken back before the guard reads the answer", () => {
  it("Codex: the guard does not run the call allowed and then moved to Done", async () => {
    const board = await workingBoard("codex");
    const out = await allowThenDone(board, runGuard(board, ["codex"], PUSH, { SWARM_BOARD_GUARD_POLL_MS: "2500" }));
    expect(decisionOf(out.stdout)).toBe("deny");
    expect(await used(board)).toEqual([]);
  });

  it("Claude Code: the dialog's hook denies the request allowed and then moved to Done", async () => {
    const board = await workingBoard();
    const out = await allowThenDone(board, runGuard(board, ["claude"], PERMISSION_REQUEST, { SWARM_BOARD_GUARD_POLL_MS: "2500" }));
    expect(decisionOf(out.stdout)).toBe("deny");
    expect(await used(board)).toEqual([]);
  });
});

describe("a permission the guard used", () => {
  it("is recorded on the task, and z can no longer take the answer back", async () => {
    const board = await workingBoard("codex");
    const hook = runGuard(board, ["codex"], PUSH, { SWARM_BOARD_GUARD_POLL_MS: "50" });
    const ask = await nextOpenAsk(board);
    await board.store.act(board.taskId, "go");
    expect(decisionOf((await hook).stdout)).toBe("allow");

    expect((await used(board)).map((e) => e.data.askId)).toEqual([ask.id]);
    await expect(board.store.undo(board.orgId)).rejects.toThrow(/already/);
  });

  it("a retry under the same permission is recorded too", async () => {
    const board = await workingBoard("codex");
    const first = runGuard(board, ["codex"], PUSH, { SWARM_BOARD_GUARD_POLL_MS: "50" });
    await nextOpenAsk(board);
    await board.store.act(board.taskId, "go");
    await first;
    expect(decisionOf((await runGuard(board, ["codex"], PUSH)).stdout)).toBe("allow");
    expect(await used(board)).toHaveLength(2);
  });
});
