// The project (repository folder name) that tasks about swarm-board itself go to.
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** The folder name of the repository this code runs from: the default `systemProject`. */
export const REPO_NAME = basename(resolve(import.meta.dirname, "../../.."));

/** tools.json `systemProject` of the org (`SWARM_BOARD_ORGS_DIR`), else the default. */
export function systemProjectOf(env: Record<string, string | undefined>, orgKey: string): string {
  if (!env.SWARM_BOARD_ORGS_DIR) return REPO_NAME;
  try {
    const tools = JSON.parse(readFileSync(join(env.SWARM_BOARD_ORGS_DIR, orgKey.toLowerCase(), "tools.json"), "utf8")) as { systemProject?: string };
    return tools.systemProject || REPO_NAME;
  } catch {
    return REPO_NAME;
  }
}
