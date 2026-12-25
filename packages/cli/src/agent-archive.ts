// tools.json `agentArchive`: an agent may archive a task nobody holds without the person's words. With
// `unassignedNeedsWords: true` an unassigned one (where the person keeps their own work) takes their words.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orgsDirOf } from "./delivery.ts";

/**
 * Read at each move, so a change of tools.json applies without a restart. No tools.json or no `agentArchive`: no words
 * needed. A file or a setting that cannot be read as written: the task is kept.
 */
export function unassignedArchiveNeedsWordsFor(env: Record<string, string | undefined>): (orgKey: string) => boolean {
  const orgsDir = orgsDirOf(env);
  return (orgKey) => {
    let setting: unknown;
    try {
      setting = (JSON.parse(readFileSync(join(orgsDir, orgKey.toLowerCase(), "tools.json"), "utf8")) as { agentArchive?: unknown } | null)?.agentArchive;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ENOENT";
    }
    if (setting === undefined) return false;
    return (setting as { unassignedNeedsWords?: unknown } | null)?.unassignedNeedsWords !== false;
  };
}
