import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DEFAULT_PROJECT_ROOTS, REPO_NAME } from "@swarm-board/cli";

export { DEFAULT_PROJECT_ROOTS, REPO_NAME };

/** A project is a repository directory name: one path segment, no `.` / `..`. */
const PROJECT_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** The roots as absolute folders: `~/` and relative entries are under `home`. */
export const rootDirs = (home: string, roots: readonly string[] = DEFAULT_PROJECT_ROOTS): string[] =>
  roots.map((r) => (isAbsolute(r) ? r : join(home, r.replace(/^~(\/|$)/, ""))));

/** The task's project directory: `<root>/<project>` in the first root that has it. Null when none does. */
export function projectDir(home: string, project: string | null, roots?: readonly string[]): string | null {
  if (!project || !PROJECT_NAME.test(project)) return null;
  for (const parent of rootDirs(home, roots)) {
    const dir = join(parent, project);
    if (existsSync(dir)) return dir;
  }
  return null;
}
