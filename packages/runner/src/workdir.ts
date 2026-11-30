import { existsSync, mkdirSync, readdirSync } from "node:fs";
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

/** Holds the folders of tasks that belong to no project, one each. It sits in a project root, so the trust the
 * person gave that root covers them (Claude Code asks again in a folder it was not given for). */
const CHORES = "swarm-board-work";

/** The folder of a task without a project, made when it is not there. */
export function choreDir(home: string, identifier: string, roots?: readonly string[]): string {
  const dirs = rootDirs(home, roots);
  const dir = join(dirs.find((d) => existsSync(d)) ?? dirs[0]!, CHORES, identifier.toLowerCase());
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The names a task's project can be: the folders in the roots (worktree holders and the chores folder are not). */
export function listProjects(home: string, roots?: readonly string[]): string[] {
  const names = rootDirs(home, roots).flatMap((root) =>
    existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [],
  );
  return [...new Set(names)].filter((n) => PROJECT_NAME.test(n) && !n.startsWith(".") && !/\.(wt|worktrees)$/.test(n) && n !== CHORES).sort();
}
