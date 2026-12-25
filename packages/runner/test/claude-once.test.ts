import { describe, expect, it } from "vitest";
import { claudeOnce } from "../src/claude-once.ts";
import { world } from "./support.ts";

/** The MCP servers one call may load: "all" of the account's, or the addresses its settings allow. */
async function serversFor(allowedTools: string[], noMcp = false) {
  const w = await world();
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", result: "ok" }) });
  await claudeOnce("hello", { env: w.fakes.env, cwd: `${w.fakes.root}/state`, tools: [], allowedTools, noMcp });
  const { args } = w.fakes.calls("claude")[0]!;
  if (args.includes("--strict-mcp-config")) return "none";
  const at = args.indexOf("--settings");
  if (at < 0) return "all";
  const { allowedMcpServers } = JSON.parse(args[at + 1]!) as { allowedMcpServers: { serverUrl: string }[] };
  return allowedMcpServers.map((s) => new URL(s.serverUrl).hostname).sort();
}

describe("the connectors a headless call loads", () => {
  it("are only those its allowed tools belong to, each once", async () => {
    expect(await serversFor(["mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread"])).toEqual(["gmailmcp.googleapis.com"]);
    expect(await serversFor(["Bash(gh pr view:*)", "mcp__claude_ai_Slack__slack_read_thread", "mcp__claude_ai_Google_Calendar__list_events"]))
      .toEqual(["calendarmcp.googleapis.com", "mcp.slack.com"]);
  });

  it("are all of them when a tool's server is not known here, so the call still has it", async () => {
    expect(await serversFor(["mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Notion__notion-search"])).toBe("all");
    expect(await serversFor(["mcp__claude_ai_Gmail__get_thread", "mcp__gbrain__query"])).toBe("all");
  });

  it("are none for a call that uses no MCP server", async () => {
    expect(await serversFor([], true)).toBe("none");
  });
});
