// One `claude -p` call with an explicit, read-only tool list (subscription login, no API key, no SDK).
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { run, type Env } from "./exec.ts";
import { assertNoApiKey } from "./llm.ts";

const TIMEOUT_MS = 10 * 60_000;

/** Where each claude.ai connector the runner's calls use is served, by its name in `mcp__claude_ai_<name>__<tool>`. */
const CONNECTOR_URLS: Record<string, string> = {
  Gmail: "https://gmailmcp.googleapis.com/mcp/v1",
  Google_Calendar: "https://calendarmcp.googleapis.com/mcp/v1",
  Google_Docs: "https://docsmcp.googleapis.com/mcp/v1",
  Google_Drive: "https://drivemcp.googleapis.com/mcp/v1",
  Slack: "https://mcp.slack.com/mcp",
};

/** `--settings` that load only the connectors `allowedTools` names. Without them every connector of the account loads,
 * and the descriptions of all their tools (some 200k tokens) are sent with each call. A server not listed above: null,
 * so that everything loads and the call still works. */
function connectorSettings(allowedTools: readonly string[]): string | null {
  const names = new Set(allowedTools.filter((t) => t.startsWith("mcp__")).map((t) => /^mcp__claude_ai_(.+?)__/.exec(t)?.[1] ?? ""));
  const urls = [...names].map((n) => CONNECTOR_URLS[n]);
  if (!urls.length || urls.some((u) => !u)) return null;
  return JSON.stringify({ allowedMcpServers: urls.map((serverUrl) => ({ serverUrl })) });
}

export interface ClaudeOnceOptions {
  env: Env;
  cwd: string;
  /** Built-in tools to make available (e.g. ["Read", "Grep"]); [] = none. */
  tools: readonly string[];
  /** Tools that run without asking (built-in or `mcp__server__tool`). Anything else is denied in -p mode. */
  allowedTools: readonly string[];
  /** True: no MCP servers at all. False: of the logged-in account's MCP connectors, those `allowedTools` names are loaded. */
  noMcp: boolean;
  model?: string;
  /** What the call used, when claude reports it (also for a reply that is an error). */
  onUsage?: (usage: ClaudeUsage) => void;
}

export interface ClaudeUsage {
  tokens: { input: number; output: number; cacheWrite: number; cacheRead: number };
  costUsd: number | null;
}

/** Runs claude -p once and returns the final result text. */
export async function claudeOnce(prompt: string, o: ClaudeOnceOptions): Promise<string> {
  assertNoApiKey(o.env);
  mkdirSync(o.cwd, { recursive: true });
  const env = { ...o.env };
  delete env.ANTHROPIC_API_KEY;
  const settings = o.noMcp ? null : connectorSettings(o.allowedTools);
  const args = [
    "-p",
    "--session-id",
    randomUUID(),
    ...(o.model ? ["--model", o.model] : []),
    "--output-format",
    "json",
    // --restricted: the user's settings files (their allow lists, hooks) do not apply, so only `allowedTools` can run.
    "--restricted",
    "--tools",
    o.tools.join(","),
    ...(o.allowedTools.length ? ["--allowedTools", o.allowedTools.join(",")] : []),
    ...(o.noMcp ? ["--strict-mcp-config"] : []),
    ...(settings ? ["--settings", settings] : []),
    "--",
    prompt,
  ];
  type ResultMessage = {
    type?: string;
    result?: string;
    is_error?: boolean;
    usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
    total_cost_usd?: number;
  };
  const parsed = JSON.parse(await run("claude", args, env, { cwd: o.cwd, timeoutMs: TIMEOUT_MS })) as ResultMessage | ResultMessage[];
  const out = (Array.isArray(parsed) ? parsed.filter((m) => m.type === "result").at(-1) : parsed) ?? {};
  const u = out.usage;
  if (u) {
    o.onUsage?.({
      tokens: { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 },
      costUsd: out.total_cost_usd ?? null,
    });
  }
  if (out.is_error || typeof out.result !== "string") throw new Error(`claude -p failed: ${out.result ?? "no result"}`);
  return out.result;
}
