// The last step in the person's name (mail, purchases, publishing, deploying to production): a Claude Code pane
// takes it only with the person's permission for that content, else it leaves a draft for review. This is
// swarm-board's flow, not a permission rule: what may run at all is decided by Claude Code's own permissions
// (~/.claude/settings.json). Slack is checked in slack.ts.
import { commands } from "./shell-write.ts";
import { slackMessage } from "./slack.ts";

export interface Stop {
  what: string;
  /** It sends a saved draft whose content the call does not carry, so nobody can approve it by reading it. */
  unseenDraft?: boolean;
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
const READS = new Set(["get", "list", "read", "search", "fetch"]);
/** A date in one of these makes the call send or publish later by itself (a plan date does not, so it is not here). */
const SCHEDULE_KEYS = ["publish_at", "publishAt", "scheduled_at", "scheduledAt", "schedule_at", "send_at", "sendAt", "post_at", "scheduled_publish_time"];
const DRAFT_ID_KEYS = ["draftId", "draft_id"];

/** Whether the input, at any depth, gives one of the keys a value. */
function has(input: unknown, keys: string[]): boolean {
  if (!input || typeof input !== "object") return false;
  return Object.entries(input).some(([k, v]) => (keys.includes(k) && v !== null && v !== "" && v !== false && v !== undefined) || has(v, keys));
}

function mcpStop(toolName: string, input: Record<string, unknown> | undefined): Stop | null {
  const [, server = "", ...op] = toolName.split("__");
  // Slack messages and drafts have their own rules (slack.ts).
  if (OWN_SERVERS.has(server) || slackMessage(toolName, input)) return null;
  const ws = words(op.join("_"));
  const reading = ws.some((w) => READS.has(w));
  const draftWord = ws.includes("draft") || ws.includes("drafts");
  const sendWord = !reading && ws.includes("send");
  const what =
    !reading && has(input, SCHEDULE_KEYS)
      ? `a scheduled send or post (${toolName})`
      : MAIL_SERVER.test(server) && ws.some((w) => MAIL_SEND.has(w)) && (!draftWord || sendWord)
        ? `sending mail (${toolName})`
        : sendWord
          ? `sending (${toolName})`
          : ws.some((w) => PAY_VERBS.has(w))
            ? `a purchase or payment (${toolName})`
            : ws.includes("publish")
              ? `publishing (${toolName})`
              : null;
  if (!what) return null;
  return has(input, DRAFT_ID_KEYS) || (sendWord && draftWord) ? { what, unseenDraft: true } : { what };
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

/** The final step this tool call would take in the person's name, or null. */
export function autonomyStop(toolName: string | undefined, input: Record<string, unknown> | undefined): Stop | null {
  if (!toolName) return null;
  const c = input?.command;
  if (toolName.startsWith("mcp__")) return mcpStop(toolName, input);
  const what = SHELL_TOOLS.has(toolName) ? shellStop(Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "") : null;
  return what ? { what } : null;
}
