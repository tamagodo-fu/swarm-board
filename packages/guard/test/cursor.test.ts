import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GUARD_BIN } from "../src/index.ts";
import { nextOpenAsk, runGuard, workingBoard, type Board } from "./support.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");

/** The payloads as the Cursor CLI sends them. */
const pre = (tool_name: string, tool_input: Record<string, unknown>) => ({
  hook_event_name: "preToolUse",
  conversation_id: "c-1",
  workspace_roots: ["/tmp"],
  tool_name,
  tool_input,
});
const PUSH = pre("Shell", { command: "git push origin main", cwd: "", timeout: 30000 });
/** As the runner starts it: the pane names its executor, which holds the task's lease. */
const guard = (board: Board, input: unknown, env: Record<string, string> = {}) =>
  runGuard(board, ["cursor"], input, { SWARM_BOARD_AGENT: "cursor-carbon", ...env });
const run = async (input: unknown, env: Record<string, string> = {}) => guard(await workingBoard("cursor-carbon"), input, env);

describe("Cursor preToolUse hook", () => {
  it("holds an outside write until the person allows it, and answers in Cursor's form", async () => {
    const board = await workingBoard("cursor-carbon");
    const hook = guard(board, PUSH);
    const ask = await nextOpenAsk(board);
    expect(ask.agent).toBe("cursor-carbon");
    expect(ask.payload).toEqual({ tool_name: "Bash", tool_input: { command: "git push origin main" } });
    await board.store.act(board.taskId, "go");
    expect(JSON.parse((await hook).stdout)).toEqual({ permission: "allow" });
  });

  it("denies with the person's comment", async () => {
    const board = await workingBoard("cursor-carbon");
    const hook = guard(board, PUSH);
    await nextOpenAsk(board);
    await board.store.act(board.taskId, "reject", { comment: "push after review" });
    expect(JSON.parse((await hook).stdout)).toEqual({ permission: "deny", user_message: "push after review", agent_message: "push after review" });
  });

  it("shows the folder a command runs in, so a grant does not carry to another one", async () => {
    const board = await workingBoard("cursor-carbon");
    const hook = guard(board, pre("Shell", { command: "git push origin main", cwd: "/tmp/other", timeout: 30000 }));
    expect((await nextOpenAsk(board)).payload).toEqual({ tool_name: "Bash", tool_input: { command: "git push origin main", cwd: "/tmp/other" } });
    await board.store.act(board.taskId, "reject");
    await hook;
  });

  it("saves a Slack draft without asking: the person reads it in review", async () => {
    const board = await workingBoard("cursor-carbon");
    const out = await guard(board, pre("MCP:slack_send_message_draft", { channel_id: "C1", message: "hi" }));
    expect(JSON.parse(out.stdout)).toEqual({ permission: "allow" });
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("refuses a browser tool that opens the board, though the call names no server", async () => {
    const board = await workingBoard("cursor-carbon");
    const out = await guard(board, pre("MCP:navigate_page", { url: "http://localhost:9/" }), { SWARM_BOARD_PORT: "9" });
    expect(JSON.parse(out.stdout).permission).toBe("deny");
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("denies when nobody answers in time", async () => {
    const out = await run(PUSH, { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" });
    expect(JSON.parse(out.stdout).permission).toBe("deny");
  });

  it("holds an MCP call that writes", async () => {
    const board = await workingBoard("cursor-carbon");
    const hook = guard(board, pre("MCP:send_message", { text: "hi" }));
    expect((await nextOpenAsk(board)).payload).toMatchObject({ tool_name: "mcp__unknown-mail-browser__send_message" });
    await board.store.act(board.taskId, "reject");
    expect(JSON.parse((await hook).stdout).permission).toBe("deny");
  });

  it.each([
    ["a read", pre("Read", { file_path: "/tmp/a.txt" })],
    ["an MCP read", pre("MCP:search_pages", { query: "x" })],
    ["a local command", pre("Shell", { command: "ls", cwd: "/tmp" })],
  ])("always says allow for %s: Cursor blocks a hook that prints nothing", async (_, input) => {
    const out = await run(input);
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({ permission: "allow" });
  });

  it.each([
    ["an answer only the person gives", pre("Shell", { command: "sb tasks done EX-1", cwd: "/tmp" })],
    ["the board's own tool for the person", pre("MCP:tasks_done", { id: "EX-1" })],
    ["rewriting the guard", pre("Write", { file_path: join(REPO, "packages/guard/src/hook.ts"), content: "" })],
    ["deleting the guard", pre("Delete", { file_path: join(REPO, "packages/guard/src/hook.ts") })],
    ["forwarding a saved mail draft nobody can read", pre("MCP:forward_email", { draft_id: "d-1" })],
    ["deleting the folder that holds it", pre("Delete", { file_path: join(REPO, "packages") })],
  ])("refuses %s without asking", async (_, input) => {
    const board = await workingBoard("cursor-carbon");
    const out = await guard(board, input);
    expect(JSON.parse(out.stdout).permission).toBe("deny");
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("prints an empty object after a tool ran", async () => {
    const out = await run({ ...pre("Shell", { command: "ls" }), hook_event_name: "postToolUse" });
    expect(JSON.parse(out.stdout)).toEqual({});
  });

  it("says allow in a pane that is no swarm-board run", async () => {
    const out = await run(PUSH, { SWARM_BOARD_TASK: "" });
    expect(JSON.parse(out.stdout)).toEqual({ permission: "allow" });
  });

  it("exits 2 (a block) on input it cannot read", async () => {
    const out = await run("not an object");
    expect(out.code).toBe(2);
  });
});

describe("agents/cursor/hooks.json", () => {
  const { hooks } = JSON.parse(readFileSync(join(REPO, "agents/cursor/hooks.json"), "utf8"));

  it("blocks when the guard fails, and waits as long as an ask can", () => {
    expect(hooks.preToolUse[0]).toMatchObject({ failClosed: true, timeout: 3600 });
  });

  it("allows outside swarm-board: Cursor would block everything if the hook printed nothing", () => {
    for (const hook of [hooks.preToolUse[0], hooks.postToolUse[0]]) {
      const command = hook.command.replace("__NODE__", process.execPath).replace("__SWARM_BOARD_REPO__", REPO);
      const out = execFileSync("sh", ["-c", command], { env: { PATH: process.env.PATH ?? "" }, input: "x".repeat(1_000_000) }).toString();
      // Read the payload first: exiting without it breaks the pipe, which Cursor could count as a failed hook.
      expect(command).toContain("cat >/dev/null; echo");
      expect(typeof JSON.parse(out)).toBe("object");
      expect(command).toContain(`${GUARD_BIN} cursor`);
    }
  });
});
