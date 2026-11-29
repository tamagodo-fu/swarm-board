// A task of a worktree project runs in a git worktree of its own: `<checkout>.wt/<identifier>`, branch
// `wk/<identifier>`. What the runner made is recorded under <stateDir>/worktrees/, one file per task, and only
// those are ever removed.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Task } from "@swarm-board/core";
import { run, type Env } from "./exec.ts";
import { hasTab } from "./tabs.ts";

export interface Worktree {
  path: string;
  branch: string;
  /** The project has a pnpm lockfile: its agent installs before anything else. */
  install: boolean;
}

interface Made {
  taskId: string;
  repo: string;
  path: string;
}

const dirOf = (stateDir: string) => join(stateDir, "worktrees");

// The runner is not confined and an ordinary agent of the repository can write its .git: run none of its hooks.
// (Filters in its config still run, as they would in that agent's own git. A confined pane cannot write .git.)
const git = (env: Env, repo: string, args: string[]) =>
  run("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], env);

/** The branch checked out in `path`, when it is a worktree of `repo`. */
async function branchAt(env: Env, repo: string, path: string): Promise<string | null> {
  const real = realpathSync(path);
  for (const block of (await git(env, repo, ["worktree", "list", "--porcelain"])).split("\n\n")) {
    const dir = /^worktree (.+)$/m.exec(block)?.[1];
    if (dir && existsSync(dir) && realpathSync(dir) === real) return /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? "";
  }
  return null;
}

/** Makes the task's worktree from main (or its branch, if that is left from before), or reuses it. */
export async function ensureWorktree(env: Env, stateDir: string, repo: string, task: Task): Promise<Worktree> {
  const name = task.identifier.toLowerCase();
  const path = join(`${repo}.wt`, name);
  let branch = `wk/${name}`;
  if (existsSync(path)) {
    const current = await branchAt(env, repo, path);
    if (current === null) throw new Error(`${path} exists and is not a worktree of ${repo}`);
    branch = current || branch;
  } else {
    // A folder deleted by hand stays registered, and git then refuses to add it again.
    await git(env, repo, ["worktree", "remove", path]).catch(() => {});
    const left = await git(env, repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
    await git(env, repo, ["worktree", "add", ...(left ? [path, branch] : ["-b", branch, path, "main"])]);
  }
  mkdirSync(dirOf(stateDir), { recursive: true });
  writeFileSync(join(dirOf(stateDir), `${task.id}.json`), JSON.stringify({ taskId: task.id, repo, path } satisfies Made));
  return { path, branch, install: existsSync(join(path, "pnpm-lock.yaml")) };
}

/** Removes the worktrees of Done tasks. Git refuses one with changes left (never forced): a later tick tries again.
 * The branch stays. */
export async function removeDoneWorktrees(store: Store, env: Env, stateDir: string, orgId: string): Promise<void> {
  let files: string[];
  try {
    files = readdirSync(dirOf(stateDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }
  for (const file of files) {
    const record = join(dirOf(stateDir), file);
    const made = JSON.parse(readFileSync(record, "utf8")) as Made;
    const task = await store.getTask(made.taskId);
    // A tab still open means its agent may be at work there (it waits on the person).
    if (!task || task.orgId !== orgId || task.state.type !== "completed" || hasTab(stateDir, task.id)) continue;
    const removed = !existsSync(made.path) || (await git(env, made.repo, ["worktree", "remove", made.path]).then(() => true, () => false));
    if (removed) rmSync(record, { force: true });
  }
}
