// The Copilot CLI hands a `PreToolUse` hook the form the other agents share. An MCP tool is named its own way,
// `<server>-<tool>`, where both parts may hold hyphens, and the documented answer has the decision at the top level.
import type { HookInput, HookOutput } from "./hook.ts";
import { isOutsideWrite } from "./outside-write.ts";
import { HUMAN_MCP } from "./self-approval.ts";

const BOARD = /^swarm[-_]board-([a-z_]+)$/;
/** Any server that is not the board or Slack is taken for what is checked hardest: a mail server and a browser. */
const OTHER = "mcp__unknown-mail-browser__";

function mcpName(name: string, input: HookInput["tool_input"]): string {
  const tool = name.slice(name.lastIndexOf("-") + 1);
  const board = BOARD.exec(name)?.[1] ?? (HUMAN_MCP.test(tool) ? tool : undefined);
  if (board) return `mcp__swarm-board__${board}`;
  if (tool.startsWith("slack_")) return `mcp__slack__${tool}`;
  // Where the server's name ends is not told, so the call is a write if either reading of it is one.
  return OTHER + (isOutsideWrite(OTHER + name, input) ? name : tool);
}

// The built-in tools that may run: those the rules read (under the names the CLI maps them to), and those that only
// read or steer the session. Any other would pass every rule unread: `write_bash` types into a running shell, a
// workflow or schedule runs later, and a new version may add more.
const BUILT_IN = new Set([
  "Bash", "Write", "Edit",
  "Read", "Grep", "Glob", "WebFetch", "WebSearch", "web_search", "Agent", "Skill", "skill", "TodoWrite", "report_intent",
  "read_bash", "stop_bash", "list_bash", "read_agent", "list_agents", "write_agent", "stop_agent",
  "task_complete", "exit_plan_mode", "fetch_copilot_cli_documentation", "lexical_code_search", "semantic_code_search",
]);

/** No built-in tool of the CLI has a hyphen in its name; an MCP tool always has one. */
const isMcp = (name: string) => name.includes("-");

/** Why a call is refused before any rule reads it, or null. */
export function unreadTool(input: HookInput): string | null {
  const name = input.tool_name;
  if (!name || isMcp(name) || BUILT_IN.has(name)) return null;
  return `swarm-board: refused: the tool ${name} is not one the guard can check. Do the same with bash (the whole command at once), create or edit.`;
}

export function fromCopilot(input: HookInput): HookInput {
  const name = input.tool_name;
  // A patch comes as one string; the rules look for it under `patch`.
  const patched = typeof input.tool_input === "string" ? { ...input, tool_input: { patch: input.tool_input } } : input;
  return name && isMcp(name) ? { ...patched, tool_name: mcpName(name, patched.tool_input) } : patched;
}

/** The CLI also takes the others' nested form today, but its reference names only this one. */
export const toCopilot = (out: HookOutput): HookOutput => (out?.hookSpecificOutput as HookOutput | undefined) ?? out;
