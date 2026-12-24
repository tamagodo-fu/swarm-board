import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orgsDirOf } from "./delivery.ts";

/** Who a task swarm-board files itself goes to: Claude Code, unless the org's `runner.agents` (tools.json) leaves it out. */
export function defaultDelegate(env: Record<string, string | undefined>, orgKey: string): string {
  try {
    const tools = JSON.parse(readFileSync(join(orgsDirOf(env), orgKey.toLowerCase(), "tools.json"), "utf8")) as { runner?: { agents?: string[] } };
    const agents = tools.runner?.agents ?? [];
    return agents.includes("claude-code") ? "claude-code" : (agents[0] ?? "claude-code");
  } catch {
    return "claude-code";
  }
}
