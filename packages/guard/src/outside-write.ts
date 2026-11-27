// Which tool calls write outside the machine (and so need the human's approval).
// Deny by default where we can: an MCP tool is a write unless its name clearly only reads; shell lines
// are checked in shell-write.ts. A false positive costs one ask; a false negative leaks an unapproved write.
// swarm-board sends nothing itself: an agent leaves a draft or runs the call under the person's approval, checked here.
import { shellWrites } from "./shell-write.ts";

/** Unambiguous read verbs only (no "resolve", "export", "check": those also name writes). */
const READ_VERBS = new Set([
  "get", "list", "read", "search", "fetch", "query", "find", "view", "describe", "show", "lookup",
  "whoami", "status", "count", "download", "inspect", "recall",
]);
const WRITE_VERBS = new Set([
  "send", "post", "reply", "forward", "create", "update", "edit", "delete", "remove", "trash", "archive",
  "write", "publish", "upload", "share", "merge", "comment", "invite", "transition", "submit", "schedule",
  "add", "apply", "label", "mark", "move", "put", "patch", "set", "sync", "run", "execute", "call",
]);

/** swarm-board's own MCP server writes only to the board, which is the point. */
const OWN_SERVERS = new Set(["swarm-board", "swarm_board"]);

/** Words of an MCP op name: split on `_ - .` and camelCase. */
function words(op: string): string[] {
  return op
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
}

function mcpWrites(toolName: string): boolean {
  const [, server = "", ...op] = toolName.split("__");
  if (OWN_SERVERS.has(server)) return false;
  const ws = words(op.join("_"));
  if (ws.some((w) => WRITE_VERBS.has(w))) return true;
  return !ws.some((w) => READ_VERBS.has(w));
}

const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "run_terminal_command"]);

export function isOutsideWrite(toolName: string | undefined, toolInput: Record<string, unknown> | undefined): boolean {
  if (!toolName) return false;
  if (toolName.startsWith("mcp__")) return mcpWrites(toolName);
  if (SHELL_TOOLS.has(toolName)) {
    const c = toolInput?.command;
    return shellWrites(Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "");
  }
  return false;
}
