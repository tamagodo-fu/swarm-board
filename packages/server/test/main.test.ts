// The real server process: it opens the same ledger as `sb` and the runner.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Runs the server until it says it listens (then stops it) or exits. */
function start(extra: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "sb-main-"));
  dirs.push(dir);
  const env = { PATH: process.env.PATH!, HOME: dir, SWARM_BOARD_PORT: "0", SWARM_BOARD_STATE_DIR: join(dir, "state"), ...extra };
  const child = spawn(process.execPath, [MAIN], { env, cwd: dir });
  let out = "";
  const done = new Promise<{ out: string; listened: boolean }>((resolve) => {
    const take = (b: Buffer) => {
      out += b;
      if (/swarm-board: http/.test(out)) child.kill("SIGTERM");
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("close", () => resolve({ out, listened: /swarm-board: http/.test(out) }));
  });
  return { dir, done };
}

describe("server process: which ledger it opens", () => {
  it("uses SWARM_BOARD_DATABASE_URL even when SWARM_BOARD_DB is also set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-main-db-"));
    dirs.push(dir);
    const db = join(dir, "board.db");
    // Nothing listens on port 1: a server that goes to Postgres fails to start, and never touches the file.
    const run = start({ SWARM_BOARD_DB: db, SWARM_BOARD_DATABASE_URL: "postgresql://u:hunter2@127.0.0.1:1/board" });
    const { listened, out } = await run.done;

    expect(listened).toBe(false);
    expect(existsSync(db)).toBe(false);
    expect(out).toContain("ECONNREFUSED");
    // The URL carries a password.
    expect(out).not.toContain("hunter2");
  });

  it("without any setting uses the same file as sb, under the home folder", async () => {
    const run = start({});
    const { listened } = await run.done;

    expect(listened).toBe(true);
    expect(existsSync(join(run.dir, ".local/state/swarm-board/board.db"))).toBe(true);
  });
});
