import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GUARD_BIN } from "../src/index.ts";
import { nextOpenAsk, runGuard, workingBoard, type Board } from "./support.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");

/** The payloads as the Copilot CLI sends them to a `PreToolUse` hook. */
const pre = (tool_name: string, tool_input: Record<string, unknown>) => ({
  hook_event_name: "PreToolUse",
  session_id: "s-1",
  cwd: "/tmp",
  tool_name,
  tool_input,
});
const PUSH = pre("Bash", { command: "git push origin main" });
/** As the runner starts it: the pane names its executor, which holds the task's lease. */
const guard = (board: Board, input: unknown, env: Record<string, string> = {}) =>
  runGuard(board, ["copilot"], input, { SWARM_BOARD_AGENT: "copilot-neon", ...env });
const run = async (input: unknown) => guard(await workingBoard("copilot-neon"), input);
/** The documented form: the decision at the top level. */
const decision = (stdout: string) => JSON.parse(stdout).permissionDecision;

describe("Copilot PreToolUse hook", () => {
  it("holds an outside write until the person allows it", async () => {
    const board = await workingBoard("copilot-neon");
    const hook = guard(board, PUSH);
    expect((await nextOpenAsk(board)).agent).toBe("copilot-neon");
    await board.store.act(board.taskId, "go");
    expect(decision((await hook).stdout)).toBe("allow");
  });

  it.each([
    ["slack-slack_schedule_message", "mcp__slack__slack_schedule_message"],
    ["github-mcp-server-create_issue", "mcp__unknown-mail-browser__github-mcp-server-create_issue"],
    // A server whose name reads like a read does not hide what its tool does.
    ["search-hub-wipe", "mcp__unknown-mail-browser__wipe"],
    // Nor does a tool name that ends like one.
    ["notes-delete-list", "mcp__unknown-mail-browser__notes-delete-list"],
  ])("asks the person about the MCP write %s", async (name, shown) => {
    const board = await workingBoard("copilot-neon");
    const hook = guard(board, pre(name, { message: "hi" }));
    expect((await nextOpenAsk(board)).payload).toMatchObject({ tool_name: shown });
    await board.store.act(board.taskId, "reject");
    expect(decision((await hook).stdout)).toBe("deny");
  });

  it.each(["github-mcp-server-search_users", "swarm-board-tasks_get"])("lets the MCP call %s through", async (name) => {
    expect(await run(pre(name, { query: "x" }))).toMatchObject({ code: 0, stdout: "" });
  });

  it("refuses a board tool only the person uses", async () => {
    expect(decision((await run(pre("swarm-board-tasks_done", { id: "EX-1" }))).stdout)).toBe("deny");
  });

  // A tool the rules do not read (typing into a running shell, a scheduled run…) would pass every one of them.
  it.each(["write_bash", "str_replace_editor", "apply_patch", "run_dynamic_workflow", "manage_schedule", "store_memory", "sql", "a_tool_added_later"])(
    "refuses the built-in tool %s, which no rule reads",
    async (name) => {
      expect(decision((await run(pre(name, { input: "git push origin main\n" }))).stdout)).toBe("deny");
    },
  );

  it.each(["Read", "Grep", "WebFetch", "Agent", "read_bash", "stop_bash", "task_complete"])("lets the built-in tool %s through", async (name) => {
    expect(await run(pre(name, {}))).toMatchObject({ code: 0, stdout: "" });
  });

  it("reads the files of a patch given as one string", async () => {
    const patch = `*** Begin Patch\n*** Update File: ${join(process.env.HOME!, ".copilot", "settings.json")}\n*** End Patch`;
    expect(decision((await run({ ...pre("Edit", {}), tool_input: patch })).stdout)).toBe("deny");
  });

  it("refuses to rewrite the hooks that hold it", async () => {
    const path = join(process.env.HOME!, ".copilot", "hooks", "swarm-board.json");
    expect(decision((await run(pre("Write", { path, file_text: "{}" }))).stdout)).toBe("deny");
  });

  // The Copilot CLI runs the call when its hook times out, so the guard must block before that.
  it("blocks with exit 2 when it is about to run out of the hook's time", async () => {
    const board = await workingBoard("copilot-neon");
    const out = await guard(board, PUSH, { SWARM_BOARD_GUARD_HARD_MS: "1500", SWARM_BOARD_GUARD_TIMEOUT_MS: "600000" });
    expect(out.code).toBe(2);
  });
});

describe("agents/copilot/hooks.json", () => {
  const { hooks } = JSON.parse(readFileSync(join(REPO, "agents", "copilot", "hooks.json"), "utf8"));
  const [pretool] = hooks.PreToolUse;
  const command = (pretool.command as string).replace("__NODE__", process.execPath).replace("__SWARM_BOARD_REPO__", REPO);
  const sh = (env: Record<string, string>) => execFileSync("sh", ["-c", command], { input: JSON.stringify(PUSH), env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" });

  it("gives the guard time to answer before the CLI gives up on it", () => {
    expect(pretool.timeoutSec).toBeGreaterThanOrEqual(3600);
    expect(command).toContain(`${GUARD_BIN} copilot`);
  });

  it("says nothing outside swarm-board, so Copilot's own flow decides", () => {
    expect(sh({})).toBe("");
  });
});
