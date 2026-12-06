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

/** Reading the screen (`cua.getState()`) and opening a Slack permalink in a browser tab. */
const CUA_STATEMENT = [
  /^await cua\.getState\(\)$/,
  /^(?:(?:let|const|var) [A-Za-z_$][\w$]* = )?await cua\.createBrowserTab\("chrome", "([^"\\]+)"(?:, \{ ?sessionName: "[^"\\]*" ?\})?\)$/,
];
/** Slack's own service hosts: not a workspace, and a GET there can act (API calls, webhooks, files). */
const SLACK_SERVICE_HOSTS = new Set(["api", "hooks", "files", "app", "slack-files", "upload", "edgeapi", "wss-primary", "status"]);
const PERMALINK_QUERY: Record<string, RegExp> = { thread_ts: /^\d+\.\d+$/, cid: /^[A-Z0-9]+$/ };

/** A Slack message or channel permalink, nothing else: https, a workspace host, /archives/<channel>[/p<ts>], and
 * only the query keys a permalink carries. */
function slackPermalink(raw: string): boolean {
  if (/\/\.{1,2}(\/|$)|%|\\|@|#/.test(raw)) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const m = /^([a-z0-9-]+)\.(?:enterprise\.)?slack\.com$/.exec(u.hostname);
  if (u.protocol !== "https:" || u.port || u.username || u.password || !m || SLACK_SERVICE_HOSTS.has(m[1]!)) return false;
  if (!/^\/archives\/[A-Z0-9]+(\/p\d+)?$/.test(u.pathname)) return false;
  return [...u.searchParams].every(([k, v]) => PERMALINK_QUERY[k]?.test(v) ?? false);
}

/** A computer-use script that only reads the screen or opens a Slack permalink: each statement is one of
 * CUA_STATEMENT and nothing else (a click, typing or any other call is a write). */
function cuaReadOnly(input: Record<string, unknown> | undefined): boolean {
  const code = input?.code;
  if (typeof code !== "string") return false;
  const statements = code.split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
  return statements.length > 0 && statements.every((st) => {
    if (CUA_STATEMENT[0]!.test(st)) return true;
    const tab = CUA_STATEMENT[1]!.exec(st);
    return !!tab && slackPermalink(tab[1]!);
  });
}

/** MCP calls that read, though their name says otherwise: getting an upload URL shares nothing (completing the upload
 * does, and stays a write). */
const READ_OPS = new Set(["slack_get_file_upload_url"]);

function mcpWrites(toolName: string, input?: Record<string, unknown>): boolean {
  const [, server = "", ...op] = toolName.split("__");
  if (OWN_SERVERS.has(server)) return false;
  if (server === "cua_repl" && op.join("__") === "js") return !cuaReadOnly(input);
  if (READ_OPS.has(op[op.length - 1] ?? "")) return false;
  const ws = words(op.join("_"));
  if (ws.some((w) => WRITE_VERBS.has(w))) return true;
  return !ws.some((w) => READ_VERBS.has(w));
}

const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "run_terminal_command"]);

export function isOutsideWrite(toolName: string | undefined, toolInput: Record<string, unknown> | undefined): boolean {
  if (!toolName) return false;
  if (toolName.startsWith("mcp__")) return mcpWrites(toolName, toolInput);
  if (SHELL_TOOLS.has(toolName)) {
    const c = toolInput?.command;
    return shellWrites(Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "");
  }
  return false;
}
