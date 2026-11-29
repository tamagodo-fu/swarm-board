// Which calls count as a send, and a send of a saved draft whose content the call does not carry.
import { describe, expect, it } from "vitest";
import { autonomyStop } from "../src/index.ts";
import { nextOpenAsk, runGuard, workingBoard } from "./support.ts";

const pre = (tool_name: string, tool_input: Record<string, unknown>) => ({ session_id: "s-1", hook_event_name: "PreToolUse", tool_name, tool_use_id: "tu-1", tool_input });
const decision = (stdout: string) => (stdout ? JSON.parse(stdout).hookSpecificOutput : null);

describe("which tool calls are sends", () => {
  it.each([
    ["mcp__claude_ai_Gmail__send_draft", { draftId: "d1" }],
    ["mcp__x__drafts_send", { id: "d1" }],
    ["mcp__claude_ai_Notion__notion-send-message-to-session", { message: "m" }],
    ["mcp__typefully__create_draft", { requestBody: { publish_at: "2030-01-01T00:00:00Z", platforms: {} } }],
    ["mcp__typefully__edit_draft", { draft_id: 1, requestBody: { publish_at: "now" } }],
    ["mcp__x__create_post", { scheduled_at: "2030-01-01T00:00:00Z", text: "t" }],
  ])("holds %s", (tool, input) => {
    expect(autonomyStop(tool, input)).not.toBeNull();
  });

  it.each([
    ["mcp__claude_ai_Gmail__create_draft", { to: ["a@example.com"], body: "b" }],
    ["mcp__typefully__create_draft", { requestBody: { plan_at: "2030-01-01T00:00:00Z", platforms: {} } }],
    ["mcp__typefully__edit_draft", { draft_id: 1, requestBody: { publish_at: null } }],
    ["mcp__x__get_send_status", { id: "1" }],
    ["mcp__claude_ai_Slack__slack_send_message_draft", { channel_id: "C1", message: "m" }],
    ["mcp__claude_ai_Slack__slack_send_message", { channel_id: "C1", message: "m" }],
  ])("leaves %s to the other rules", (tool, input) => {
    expect(autonomyStop(tool, input)).toBeNull();
  });
});

describe("sending a saved draft the call does not show", () => {
  it.each([
    ["claude", "mcp__claude_ai_Gmail__send_message", { draftId: "d1" }],
    ["claude", "mcp__claude_ai_Gmail__send_message", { draftId: "d1", to: ["a@example.com"], body: "ignored by the tool" }],
    ["claude", "mcp__claude_ai_Gmail__send_draft", { draft_id: "d1" }],
    ["claude", "mcp__typefully__edit_draft", { draft_id: 1, requestBody: { publish_at: "now" } }],
    ["codex", "mcp__claude_ai_Gmail__send_draft", { draftId: "d1" }],
  ])("%s %s: denied without asking, the person sends it", async (agent, tool, input) => {
    const board = await workingBoard();
    const d = decision((await runGuard(board, [agent], pre(tool, input), { SWARM_BOARD_GUARD_TIMEOUT_MS: "200" })).stdout);
    expect(d).toMatchObject({ permissionDecision: "deny" });
    expect(d.permissionDecisionReason).toContain("sb submit");
    expect(await board.store.listOpenAsks(board.orgId)).toEqual([]);
  });

  it("a scheduled post that carries its text is asked for like a send", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], pre("mcp__typefully__create_draft", { requestBody: { publish_at: "now", platforms: { x: { posts: [{ text: "公開する本文" }] } } } }), { SWARM_BOARD_GUARD_TIMEOUT_MS: "5000" });
    const ask = await nextOpenAsk(board);
    expect(JSON.stringify(ask.payload)).toContain("公開する本文");
    await board.store.act(board.taskId, "go");
    expect(decision((await hook).stdout)).toMatchObject({ permissionDecision: "allow" });
  });
});
