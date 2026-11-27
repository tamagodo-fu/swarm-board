// @swarm-board/goals — copy an Org's Goals from its SSoT (read-only) into the store.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Goal, Store } from "@swarm-board/core";
import { readOkrDir } from "./okr.ts";

export { goalsFromOkr, MILESTONE, readOkrDir } from "./okr.ts";

/** The `goals` entry of `orgs/<org>/tools.json`. */
export interface GoalsConfig {
  /** Only OKR yaml for now (the format is described in okr.ts). */
  type: "okr-yaml";
  /** Folder with `*.yaml`. `~/` is the home folder; a relative path is relative to the org folder. */
  path: string;
}

export function readGoalsConfig(orgDir: string): GoalsConfig | null {
  let tools: { goals?: GoalsConfig | null };
  try {
    tools = JSON.parse(readFileSync(join(orgDir, "tools.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const g = tools.goals;
  if (!g) return null;
  if (g.type !== "okr-yaml" || typeof g.path !== "string" || !g.path) {
    throw new Error(`tools.json goals: expected {"type":"okr-yaml","path":"…"}`);
  }
  return g;
}

function resolvePath(orgDir: string, p: string): string {
  if (p === "~" || p.startsWith("~/")) return join(homedir(), p.slice(1));
  return isAbsolute(p) ? p : resolve(orgDir, p);
}

/**
 * Sync the Org's Goals from the source named in `<orgDir>/tools.json`.
 * Idempotent: goals are replaced by key, and goals gone from the source are removed.
 * Returns null when the Org has no goals source (tasks there show "Goal 未設定").
 */
export async function syncOrgGoals(store: Store, orgId: string, orgDir: string): Promise<Goal[] | null> {
  const config = readGoalsConfig(orgDir);
  if (!config) return null;
  const dir = resolvePath(orgDir, config.path);
  return store.syncGoals(orgId, dir, readOkrDir(dir));
}
