// gbrain (the human's knowledge base) for the Chief of Staff, read only. The server definition is taken from the
// human's Claude Code config at run time and handed to claude in a private temp file; it is never logged or copied.
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Env } from "./exec.ts";
import type { McpAllow } from "./chief-of-staff-slack.ts";

/** gbrain tools that only read (checked against the gbrain MCP tool list). Writes (put_page, remember, capture…) are left out. */
export const GBRAIN_READ_TOOLS = [
  "search",
  "search_exact",
  "query",
  "get_page",
  "list_pages",
  "resolve_slugs",
  "context_pack",
  "entity",
  "whois",
  "recall",
  "get_backlinks",
  "get_links",
  "get_timeline",
  "find_experts",
].map((t) => `mcp__gbrain__${t}`);

export interface GbrainConfig {
  /** The file for `--mcp-config` (mode 600). */
  path: string;
  /** Permission rules that keep the file tools out of the folder holding the file (it carries the token). */
  deny: string[];
  /** With `alsoAllow`: a `--settings` file allowing those servers and gbrain (a file, as gbrain's URL may carry a key). */
  settings?: string;
  remove(): void;
}

/** Writes `{mcpServers: {gbrain}}` from ~/.claude.json to a private folder; null when there is no gbrain server. */
export function writeGbrainConfig(env: Env, stateDir: string, alsoAllow: McpAllow[] = []): GbrainConfig | null {
  let server: unknown;
  try {
    const config = JSON.parse(readFileSync(join(env.HOME || homedir(), ".claude.json"), "utf8")) as { mcpServers?: Record<string, unknown> };
    server = config.mcpServers?.gbrain;
  } catch {
    return null;
  }
  if (!server || typeof server !== "object") return null;
  // Outside the state folder: the Chief of Staff may Read its working folder, and this file carries the token.
  void stateDir;
  // A fresh private folder per call (atomic, random name, 0700), removed whole afterwards.
  const dir = mkdtempSync(join(tmpdir(), "swarm-board-chief-of-staff-mcp-"));
  const path = join(dir, "gbrain.json");
  writeFileSync(path, JSON.stringify({ mcpServers: { gbrain: server } }), { mode: 0o600, flag: "wx" });
  let settings: string | undefined;
  if (alsoAllow.length) {
    const { url, command, args = [] } = server as { url?: string; command?: string; args?: string[] };
    const own: McpAllow = url ? { serverUrl: url } : { serverCommand: [command ?? "", ...args] };
    settings = join(dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ allowedMcpServers: [...alsoAllow, own] }), { mode: 0o600, flag: "wx" });
  }
  // `//` marks an absolute path in a permission rule; Read rules also cover Grep and Glob.
  return { path, ...(settings ? { settings } : {}), deny: [`Read(/${dir}/**)`], remove: () => rmSync(dir, { recursive: true, force: true }) };
}
