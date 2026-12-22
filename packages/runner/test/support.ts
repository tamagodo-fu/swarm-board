import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStoreFromEnv } from "@swarm-board/cli";
import { ALL_ORGS, openSqliteStore, type Org, type Store, type TaskInput } from "@swarm-board/core";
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

export const KEYS = ["EX", "FX", "GX"] as const;
/** Where the ledgers of three orgs may be: the board over them is the same for each. */
const LAYOUTS = {
  "one shared ledger, no table": null,
  "a table that puts every org in one file": { orgs: Object.fromEntries(KEYS.map((k) => [k, "board.db"])), entry: "board.db" },
  "a ledger per org": { orgs: Object.fromEntries(KEYS.map((k) => [k, `ledgers/${k.toLowerCase()}.db`])), entry: "ledgers/all.db" },
};
type Layout = keyof typeof LAYOUTS;
export const layouts = Object.keys(LAYOUTS) as Layout[];

/** A board of three orgs, each with one review waiting: EX-1, FX-1 and GX-1. */
export async function board(layout: Layout) {
  const fakes = makeFakes();
  const stateDir = join(fakes.root, "state");
  mkdirSync(join(stateDir, "ledgers"), { recursive: true });
  const table = LAYOUTS[layout];
  const fileOf = (key: string) => join(stateDir, table?.orgs[key] ?? "board.db");
  const orgs = {} as Record<(typeof KEYS)[number], Org>;
  for (const key of KEYS) {
    const s = await openSqliteStore(fileOf(key));
    orgs[key] = await s.createOrg({ key, name: `Org ${key}` });
    await s.close();
  }
  if (table) {
    await (await openSqliteStore(join(stateDir, table.entry))).close();
    writeFileSync(join(stateDir, "ledgers.json"), JSON.stringify(table));
  }
  const orgsDir = join(fakes.root, "orgs");
  const env: Record<string, string> = { ...fakes.env, SWARM_BOARD_DB: join(stateDir, "board.db"), SWARM_BOARD_STATE_DIR: stateDir, SWARM_BOARD_ORGS_DIR: orgsDir };
  const store = await openStoreFromEnv(env);
  for (const key of KEYS) {
    const t = await store.createTask(orgs[key].id, { title: `${key} secret report`, definition: DEF, state: "Todo", attachments: [{ url: "https://example.com/source", title: "source" }] });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "done" } });
  }
  return {
    fakes,
    store,
    stateDir,
    env,
    home: fakes.env.HOME!,
    orgs,
    all: (await store.getOrg(ALL_ORGS))!,
    /** Writes the org's tools.json. */
    tools(key: string, tools: object) {
      mkdirSync(join(orgsDir, key.toLowerCase()), { recursive: true });
      writeFileSync(join(orgsDir, key.toLowerCase(), "tools.json"), JSON.stringify(tools));
    },
    /** What an org's own ledger file has, read past the board. */
    async inFile<T>(key: string, read: (s: Store) => Promise<T>): Promise<T> {
      const s = await openSqliteStore(key === ALL_ORGS ? join(stateDir, table?.entry ?? "board.db") : fileOf(key));
      try {
        return await read(s);
      } finally {
        await s.close();
      }
    },
  };
}
export type Board = Awaited<ReturnType<typeof board>>;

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
