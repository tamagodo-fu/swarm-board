// gbrain (the human's knowledge base) for the secretary, read only. The server definition is taken from the
// human's Claude Code config at run time and handed to claude in a private temp file; it is never logged or copied.
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Env } from "./exec.ts";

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
  remove(): void;
}

/** Writes `{mcpServers: {gbrain}}` from ~/.claude.json under the state dir; null when there is no gbrain server. */
export function writeGbrainConfig(env: Env, stateDir: string): GbrainConfig | null {
  let server: unknown;
  try {
    const config = JSON.parse(readFileSync(join(env.HOME || homedir(), ".claude.json"), "utf8")) as { mcpServers?: Record<string, unknown> };
    server = config.mcpServers?.gbrain;
  } catch {
    return null;
  }
  if (!server || typeof server !== "object") return null;
  // Outside the state folder: the secretary may Read its working folder, and this file carries the token.
  void stateDir;
  // A fresh private folder per call (atomic, random name, 0700), removed whole afterwards.
  const dir = mkdtempSync(join(tmpdir(), "swarm-board-secretary-mcp-"));
  const path = join(dir, "gbrain.json");
  writeFileSync(path, JSON.stringify({ mcpServers: { gbrain: server } }), { mode: 0o600, flag: "wx" });
  // `//` marks an absolute path in a permission rule; Read rules also cover Grep and Glob.
  return { path, deny: [`Read(/${dir}/**)`], remove: () => rmSync(dir, { recursive: true, force: true }) };
}
