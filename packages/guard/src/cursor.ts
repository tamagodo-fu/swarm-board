// Cursor's hooks name their events and tools their own way, and read their own form of answer. The guard works on the
// form the other agents share, so a call is translated on the way in and the decision on the way out.
import type { HookInput, HookOutput } from "./hook.ts";
import { HUMAN_MCP } from "./self-approval.ts";

const EVENTS: Record<string, string> = { preToolUse: "PreToolUse", postToolUse: "PostToolUse" };
const TOOLS: Record<string, string> = { Shell: "Bash" };

/**
 * `MCP:<tool>` carries no server name, and some rules go by it. The board's tools for the person and Slack's are told
 * by their own names. Any other is taken for what is checked hardest: a mail server and a browser.
 */
function server(op: string): string {
  if (HUMAN_MCP.test(op)) return "swarm-board";
  return op.startsWith("slack_") ? "slack" : "unknown-mail-browser";
}

function toolName(name: string): string {
  if (!name.startsWith("MCP:")) return TOOLS[name] ?? name;
  const op = name.slice("MCP:".length);
  return `mcp__${server(op)}__${op}`;
}

export function fromCursor(raw: unknown): HookInput {
  const input = raw as Record<string, unknown>;
  if (typeof input?.hook_event_name !== "string") throw new Error("not a Cursor hook input");
  const toolInput = input.tool_input as Record<string, unknown> | undefined;
  // The shell's own timeout and an empty folder would make the same command look like another one to the person's
  // grant. A folder that is given stays: the same command elsewhere is another one.
  const { timeout: _timeout, cwd, ...shellInput } = toolInput ?? {};
  const roots = input.workspace_roots as unknown[] | undefined;
  return {
    ...input,
    hook_event_name: EVENTS[input.hook_event_name] ?? input.hook_event_name,
    tool_name: typeof input.tool_name === "string" ? toolName(input.tool_name) : undefined,
    tool_input: input.tool_name === "Shell" ? { ...shellInput, ...(cwd ? { cwd } : {}) } : toolInput,
    cwd: [cwd, input.cwd, roots?.[0]].find((v) => typeof v === "string" && v),
  };
}

/** Cursor blocks a permission hook that prints nothing, so every call gets an explicit answer. */
export function toCursor(event: string, out: HookOutput): Record<string, unknown> {
  if (event !== "PreToolUse") return {};
  const decided = out?.hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;
  if (decided?.permissionDecision !== "deny") return { permission: "allow" };
  const reason = decided.permissionDecisionReason;
  return { permission: "deny", user_message: reason, agent_message: reason };
}
