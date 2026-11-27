import { existsSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { DEFAULT_PROJECT_ROOTS } from "@swarm-board/cli";

export { DEFAULT_PROJECT_ROOTS };

/** The folder name of the repository the runner runs from: the default `systemProject`. */
export const REPO_NAME = basename(resolve(import.meta.dirname, "../../.."));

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
