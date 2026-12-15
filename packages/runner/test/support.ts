import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openSqliteStore, type Org, type Store, type TaskInput } from "@swarm-board/core";
import { makeFakes, type Fakes } from "./fakes.ts";

export const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

export interface World {
  store: Store;
  org: Org;
  dbPath: string;
  fakes: Fakes;
  clock: { now: Date; advance(ms: number): void };
  home: string;
  /** A ready Todo task in `project`. */
  todo(input?: Partial<TaskInput>): ReturnType<Store["createTask"]>;
}

export async function world(opts: { sendsOnApproval?: () => boolean } = {}): Promise<World> {
  const fakes = makeFakes();
  const home = fakes.env.HOME!;
  const clock = {
    now: new Date("2026-11-22T09:00:00.000Z"),
    advance(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
  const dbPath = join(fakes.root, "board.db");
  const store = await openSqliteStore(dbPath, { now: () => clock.now, ...opts });
  const org = await store.createOrg({ key: "EX", name: "Example" });
  return {
    store,
    org,
    dbPath,
    fakes,
    clock,
    home,
    todo: (input = {}) =>
      store.createTask(org.id, {
        title: "Reply to legal",
        definition: DEF,
        initiative: "room/KR1-1",
        project: "legal-app",
        state: "Todo",
        attachments: [{ url: "https://example.com/source", title: "source" }],
        ...input,
      }),
  };
}

/** Values that follow `flag` in argv, up to the next flag ([] without the flag). */
export function valuesOf(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const rest = args.slice(i + 1);
  const end = rest.findIndex((a) => a.startsWith("--"));
  return end < 0 ? rest : rest.slice(0, end);
}

/** The script of every agent the runner started in a pane (it types `sh '<file>'`), oldest first. */
export function launchScripts(w: World): string[] {
  return w.fakes
    .calls("herdr")
    .filter((c) => c.args[0] === "pane" && c.args[1] === "run")
    .flatMap((c) => /^sh '([^']+)'$/.exec(c.args.slice(3).join(" "))?.[1] ?? [])
    .map((file) => readFileSync(file, "utf8"));
}

/** The reply of a fake `claude -p --output-format json`. */
export const claudeResult = (result: string) => ({ stdout: JSON.stringify({ type: "result", result }) });

/** Text only the prompt that asks for a rewrite of the judgement skill has. */
export const PROPOSING = "You improve the rules triage follows";

/** The person's ~/.cursor/hooks.json with the guard in it, as the Cursor executors need. */
export function cursorGuard(home: string): void {
  mkdirSync(join(home, ".cursor"), { recursive: true });
  const preToolUse = [{ command: "exec node /x/packages/guard/bin/sb-guard.ts cursor", failClosed: true }];
  writeFileSync(join(home, ".cursor", "hooks.json"), JSON.stringify({ version: 1, hooks: { preToolUse } }));
}

export function mkProject(home: string, parent: string, name: string): string {
  const dir = join(home, parent, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();

/** A project that is a git repository with one commit on main (a pnpm project that ignores node_modules). */
export function mkRepo(w: World, name: string): string {
  const dir = mkProject(w.home, "src", name);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  git(dir, "add", "pnpm-lock.yaml", ".gitignore");
  git(dir, "commit", "-qm", "first");
  return dir;
}
