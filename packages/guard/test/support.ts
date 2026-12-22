import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { openSqliteStore, type Ask, type Store } from "@swarm-board/core";

const BIN = join(import.meta.dirname, "..", "bin", "sb-guard.ts");
export const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

export interface Board {
  store: Store;
  dbPath: string;
  orgId: string;
  taskId: string;
  runId: string;
}

// Every temp dir this test file made; removed once the file's tests are done.
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** A temp SQLite ledger with one In Progress task claimed by `agent`. */
export async function workingBoard(agent = "claude-code"): Promise<Board> {
  const dir = mkdtempSync(join(tmpdir(), "sb-guard-"));
  dirs.push(dir);
  const dbPath = join(dir, "board.db");
  const store = await openSqliteStore(dbPath);
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", state: "Todo", attachments: [{ url: "https://example.com/source", title: "source" }] });
  const { run } = await store.claimTask(t.id, { agent });
  return { store, dbPath, orgId: org.id, taskId: t.id, runId: run.id };
}

/** The same, where a table gives each org its ledger: `dbPath` is what SWARM_BOARD_DB says, and no such file is there. */
export async function splitBoard(orgs = { FX: "ledgers/fx.db", EX: "ledgers/ex.db" }): Promise<Board> {
  const dir = mkdtempSync(join(tmpdir(), "sb-guard-"));
  dirs.push(dir);
  mkdirSync(join(dir, "ledgers"));
  for (const [key, file] of Object.entries(orgs)) {
    const s = await openSqliteStore(join(dir, file));
    await s.createOrg({ key, name: key });
    await s.close();
  }
  writeFileSync(join(dir, "ledgers.json"), JSON.stringify({ orgs }));
  const store = await openSqliteStore(join(dir, orgs.EX));
  const org = (await store.getOrg("EX"))!;
  const t = await store.createTask(org.id, { title: "x", definition: DEF, state: "Todo" });
  const { run } = await store.claimTask(t.id, { agent: "codex" });
  return { store, dbPath: join(dir, "board.db"), orgId: org.id, taskId: t.id, runId: run.id };
}

export interface HookRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the real `sb-guard` executable with a hook payload on stdin. */
export function runGuard(
  board: Board,
  args: string[],
  input: unknown,
  env: Record<string, string> = {},
): Promise<HookRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: {
        PATH: process.env.PATH ?? "",
        // the test's HOME (test-isolation.ts); without it the guard reads the account's real one
        HOME: process.env.HOME ?? "",
        SWARM_BOARD_DB: board.dbPath,
        SWARM_BOARD_TASK: board.taskId,
        SWARM_BOARD_RUN: board.runId,
        SWARM_BOARD_GUARD_POLL_MS: "50",
        ...env,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(input));
  });
}

/** Waits until the board has an open ask (the hook raised it), like a human looking at the inbox. */
export async function nextOpenAsk(board: Board, after: string[] = []): Promise<Ask> {
  for (let i = 0; i < 200; i++) {
    const open = (await board.store.listOpenAsks(board.orgId)).filter((a) => !after.includes(a.id));
    if (open[0]) return open[0];
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("no ask was opened");
}
