// One-shot model calls for the secretary, through the CLIs (subscription login, no API key, no SDK).
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, type Env } from "./exec.ts";

export type Provider = "claude" | "codex";
export interface ModelChoice {
  provider: Provider;
  model?: string;
  /** claude only: `--fallback-model`, used when the model is busy or unavailable (not at a usage limit). */
  fallbackModel?: string;
}

export interface LlmReply {
  text: string;
  /** Claude session to resume next time (null for codex). */
  sessionId: string | null;
}

const TIMEOUT_MS = 5 * 60_000;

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
  /** `--mcp-config` file: the only MCP servers loaded (with `--strict-mcp-config`). Their tools must be in `allow`. */
  mcpConfig?: string;
  /** Rules refused even inside the allowed folders (`--disallowedTools`). */
  deny?: string[];
}

/** Without `access`: no tools. With it, `--restricted` ignores the user's settings (their allow rules) and confines
 * the file tools to the working folders; `dontAsk` refuses anything not allowed at once instead of waiting on a prompt.
 * MCP only from `access.mcpConfig`. */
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
  ];
}

async function callClaude(choice: ModelChoice, prompt: string, resume: string | null, env: Env, cwd: string, access?: ToolAccess): Promise<LlmReply> {
  assertNoApiKey(env);
  const session = resume ? ["--resume", resume] : ["--session-id", randomUUID()];
  const model = choice.model ? ["--model", choice.model] : [];
  const fallback = choice.fallbackModel ? ["--fallback-model", choice.fallbackModel] : [];
  const args = ["-p", ...session, ...model, ...fallback, "--output-format", "json", ...toolArgs(access), "--strict-mcp-config", "--", prompt];
  return claudeResult(await run("claude", args, env, { cwd, timeoutMs: TIMEOUT_MS }));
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

async function callCodex(choice: ModelChoice, prompt: string, env: Env, cwd: string): Promise<LlmReply> {
  const lastMessage = join(mkdtempSync(join(tmpdir(), "sb-secretary-")), "last.txt");
  const model = choice.model ? ["-m", choice.model] : [];
  const args = ["exec", ...model, "--sandbox", "read-only", "--skip-git-repo-check", "--output-last-message", lastMessage, "--", prompt];
  const stdout = await run("codex", args, env, { cwd, timeoutMs: TIMEOUT_MS });
  let text = stdout;
  try {
    text = readFileSync(lastMessage, "utf8");
  } catch {
    // Older codex without --output-last-message output: fall back to stdout.
  }
  return { text, sessionId: null };
}

/** `access` applies to claude; codex already runs in its read-only sandbox. */
export function callModel(choice: ModelChoice, prompt: string, resume: string | null, env: Env, cwd: string, access?: ToolAccess): Promise<LlmReply> {
  return choice.provider === "codex" ? callCodex(choice, prompt, env, cwd) : callClaude(choice, prompt, resume, env, cwd, access);
}

/** The first JSON object in a model's reply. */
export function parseJsonReply(text: string): Record<string, unknown> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error(`model reply has no JSON object: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}
