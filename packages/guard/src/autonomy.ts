// The last step the person takes themselves (mail, purchases, publishing, deploying to production): a Claude Code
// pane stops before it and leaves a draft for review. This is swarm-board's flow, not a permission rule: what may
// run at all is decided by Claude Code's own permissions (~/.claude/settings.json). Slack is checked in slack.ts.
import { commands } from "./shell-write.ts";

export interface Stop {
  what: string;
}

const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "run_terminal_command"]);
const PROTECTED_BRANCH = /^(\+)?(HEAD:)?(refs\/heads\/)?(main|master|production|prod)$/;

const SHELL_RULES: Array<(cmd: string, args: string[]) => string | null> = [
  (cmd, args) =>
    cmd === "git" && args.includes("push") && args.slice(args.indexOf("push") + 1).some((a) => PROTECTED_BRANCH.test(a.split(":").pop()!))
      ? "git push to the main branch"
      : null,
  (cmd, args) => (["npm", "pnpm", "yarn", "bun"].includes(cmd) && args[0] === "publish" ? `${cmd} publish` : null),
  (cmd, args) => (cmd === "vercel" && args.includes("--prod") ? "vercel --prod" : null),
  (cmd, args) => (["gcloud", "firebase"].includes(cmd) && args.includes("deploy") ? `${cmd} deploy` : null),
];

const words = (op: string) =>
  op
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);

const PAY_VERBS = new Set(["buy", "purchase", "pay", "checkout", "order"]);
const MAIL_SERVER = /gmail|mail|outlook|microsoft_365/i;
const MAIL_SEND = new Set(["send", "reply", "forward"]);
const OWN_SERVERS = new Set(["swarm-board", "swarm_board"]);

function mcpStop(toolName: string): string | null {
  const [, server = "", ...op] = toolName.split("__");
  if (OWN_SERVERS.has(server)) return null;
  const ws = words(op.join("_"));
  if (MAIL_SERVER.test(server) && ws.some((w) => MAIL_SEND.has(w)) && !ws.includes("draft")) return `sending mail (${toolName})`;
  if (ws.some((w) => PAY_VERBS.has(w))) return `a purchase or payment (${toolName})`;
  if (ws.includes("publish")) return `publishing (${toolName})`;
  return null;
}

function shellStop(line: string): string | null {
  for (const [cmd, ...args] of commands(line)) {
    if (cmd === undefined) continue;
    for (const rule of SHELL_RULES) {
      const what = rule(cmd, args);
      if (what) return what;
    }
  }
  return null;
}

/** The person's final step this tool call would take, or null. */
export function autonomyStop(toolName: string | undefined, input: Record<string, unknown> | undefined): Stop | null {
  if (!toolName) return null;
  const c = input?.command;
  const what = toolName.startsWith("mcp__") ? mcpStop(toolName) : SHELL_TOOLS.has(toolName) ? shellStop(Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "") : null;
  return what ? { what } : null;
}
