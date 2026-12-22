// The real server process: it opens the same ledger as `sb` and the runner.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openSqliteStore } from "@swarm-board/core";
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

const SB = fileURLToPath(new URL("../../cli/src/bin.ts", import.meta.url));

describe("server process: backup and restore", () => {
  it("can be backed up while it runs, and is not restored over until it stops", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-main-bak-"));
    dirs.push(dir);
    const env = { PATH: process.env.PATH!, HOME: dir, SWARM_BOARD_PORT: "0", SWARM_BOARD_STATE_DIR: join(dir, "state"), SWARM_BOARD_DB: join(dir, "state", "board.db") };
    const sb = (...args: string[]) => promisify(execFile)(process.execPath, [SB, ...args], { env, cwd: dir });
    const server = spawn(process.execPath, [MAIN], { env, cwd: dir });
    const closed = new Promise((ok) => server.on("close", ok));
    try {
      await new Promise<void>((ok) => server.stdout.on("data", (b: Buffer) => /swarm-board: http/.test(String(b)) && ok()));
      await sb("backup", join(dir, "out"));
      const backup = join(dir, "out", readdirSync(join(dir, "out"))[0]!);
      await expect(sb("restore", backup)).rejects.toMatchObject({ stderr: expect.stringContaining(`server (pid ${server.pid})`) });
      server.kill("SIGTERM");
      await closed;
      await expect(sb("restore", backup)).resolves.toMatchObject({ stdout: expect.stringContaining("restored") });
    } finally {
      server.kill("SIGKILL");
    }
  });
});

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

  it("opens every ledger of the table, and says which org is where", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-main-table-"));
    dirs.push(dir);
    for (const [file, key] of [["ex.db", "EX"], ["fx.db", "FX"]] as const) {
      const s = await openSqliteStore(join(dir, file));
      await s.createOrg({ key, name: `Org ${key}` });
      await s.close();
    }
    writeFileSync(join(dir, "ledgers.json"), JSON.stringify({ orgs: { EX: "ex.db", FX: "fx.db" }, entry: "all.db" }));
    const { listened, out } = await start({ SWARM_BOARD_DB: join(dir, "board.db") }).done;

    expect(listened).toBe(true);
    expect(out).toContain(`(db: EX ${join(dir, "ex.db")}, FX ${join(dir, "fx.db")})`);
    expect(existsSync(join(dir, "board.db"))).toBe(false);
  });

  it("without any setting uses the same file as sb, under the home folder", async () => {
    const run = start({});
    const { listened } = await run.done;

    expect(listened).toBe(true);
    expect(existsSync(join(run.dir, ".local/state/swarm-board/board.db"))).toBe(true);
  });
});
