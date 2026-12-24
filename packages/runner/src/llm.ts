// One-shot model calls for the Chief of Staff, through the claude CLI (subscription login, no API key, no SDK).
// Never codex: its permission profiles can limit what it reads, but not which commands it runs (execpolicy has no
// default deny, a PreToolUse hook that fails lets the call through; checked on 0.172.0), so it cannot be held to `access`.
import { randomUUID } from "node:crypto";
import { run, type Env } from "./exec.ts";

/** What tools.json may say. A "codex" setting runs claude (see above). */
export type Provider = "claude" | "codex";
export interface ModelChoice {
  provider: Provider;
  model?: string;
  /** claude only: `--effort` (none: claude's own). */
  effort?: string;
  /** claude only: `--fallback-model`, used when the model is busy or unavailable (not at a usage limit). */
  fallbackModel?: string;
}

export interface LlmReply {
  text: string;
  /** Claude session to resume next time. */
  sessionId: string | null;
}

const TIMEOUT_MS = 5 * 60_000;
/** Keep long UTF-8 prompts below the OS's per-argument limit. */
export const MAX_INLINE_PROMPT_BYTES = 64 * 1024;

export function assertNoApiKey(env: Env): void {
  if (env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is set: claude would bill the API instead of the subscription. Unset it.");
  }
}

/** Read-only tools for one call: built-in tools, Bash rules that run without asking, folders the file tools may read. */
export interface ToolAccess {
  tools: string[];
  allow: string[];
  dirs: string[];
  /** `--mcp-config` file. Their tools must be in `allow`. */
  mcpConfig?: string;
  /** `--settings` (JSON or a file) with `allowedMcpServers`: the account's connectors are loaded too, and of all
   * configured servers only those it allows. Without it, only `mcpConfig` loads (`--strict-mcp-config`). */
  connectors?: string;
  /** Rules refused even inside the allowed folders (`--disallowedTools`). */
  deny?: string[];
}

/** Without `access`: no tools. With it, `--restricted` ignores the user's settings (their allow rules) and confines
 * the file tools to the working folders; `dontAsk` refuses anything not allowed at once instead of waiting on a prompt. */
function toolArgs(access: ToolAccess | undefined): string[] {
  if (!access) return ["--tools", ""];
  return [
    "--restricted",
    "--permission-mode",
    "dontAsk",
    "--tools",
    access.tools.join(","),
    "--allowedTools",
    ...access.allow,
    ...access.dirs.flatMap((d) => ["--add-dir", d]),
    ...(access.deny?.length ? ["--disallowedTools", ...access.deny] : []),
    ...(access.mcpConfig ? ["--mcp-config", access.mcpConfig] : []),
    ...(access.connectors ? ["--settings", access.connectors] : []),
  ];
}

export async function callModel(choice: ModelChoice, prompt: string, resume: string | null, env: Env, cwd: string, access?: ToolAccess, timeoutMs = TIMEOUT_MS): Promise<LlmReply> {
  assertNoApiKey(env);
  const session = resume ? ["--resume", resume] : ["--session-id", randomUUID()];
  const model = choice.model ? ["--model", choice.model] : [];
  const fallback = choice.fallbackModel ? ["--fallback-model", choice.fallbackModel] : [];
  const input = Buffer.byteLength(prompt) > MAX_INLINE_PROMPT_BYTES ? prompt : undefined;
  const effort = choice.effort ? ["--effort", choice.effort] : [];
  const args = ["-p", ...session, ...model, ...effort, ...fallback, "--output-format", "json", ...toolArgs(access), ...(access?.connectors ? [] : ["--strict-mcp-config"]), ...(input === undefined ? ["--", prompt] : [])];
  // Without MCP_CONNECTION_NONBLOCKING=false, claude -p starts before the connectors are there.
  const own = access?.connectors ? { ...env, MCP_CONNECTION_NONBLOCKING: "false" } : env;
  return claudeResult(await run("claude", args, own, { cwd, timeoutMs, input }));
}

/** The answer in `claude -p --output-format json` stdout. */
export function claudeResult(stdout: string): LlmReply {
  type ResultMessage = { type?: string; result?: string; session_id?: string; is_error?: boolean };
  const parsed = JSON.parse(stdout) as ResultMessage | ResultMessage[];
  // claude -p --output-format json prints an array of messages; the last "result" message carries the answer.
  const out = (Array.isArray(parsed) ? parsed.filter((m) => m.type === "result").at(-1) : parsed) ?? {};
  if (out.is_error || typeof out.result !== "string") throw new Error(`claude -p failed: ${out.result ?? "no result"}`);
  return { text: out.result, sessionId: out.session_id ?? null };
}

/** The first JSON object in a model's reply. */
export function parseJsonReply(text: string): Record<string, unknown> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`model reply has no JSON object: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}
