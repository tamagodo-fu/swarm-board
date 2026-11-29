// The real `sb` process against a temporary SQLite file (SWARM_BOARD_DB).
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, inject, it } from "vitest";
import type {} from "../../core/test/support/pg-global-setup.ts"; // types for inject("pgUrl")

const run = promisify(execFile);
const BIN = join(import.meta.dirname, "../src/bin.ts");
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function sbIn(dir: string, extra: Record<string, string> = {}) {
  const env = { ...process.env, SWARM_BOARD_DB: join(dir, "state", "board.db"), SWARM_BOARD_AGENT: "", SWARM_BOARD_ORG: "", ...extra };
  return async (...args: string[]) => {
    try {
      const r = await run(process.execPath, [BIN, ...args], { env });
      return { code: 0, stdout: r.stdout, stderr: r.stderr };
    } catch (e) {
      const err = e as { code: number; stdout: string; stderr: string };
      return { code: err.code, stdout: err.stdout, stderr: err.stderr };
    }
  };
}

describe("sb (process)", () => {
  it("keeps the board in the SWARM_BOARD_DB file across runs, creating its folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-bin-"));
    dirs.push(dir);
    const sb = sbIn(dir);
    expect((await sb("orgs", "create", "--key", "EX", "--name", "Example")).code).toBe(0);
    expect((await sb("tasks", "create", "--title", "first")).stdout).toBe("EX-1\tTriage\tfirst\n");
    const r = await sb("tasks", "list", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)[0]).toMatchObject({ identifier: "EX-1", title: "first" });
  });

  const pgUrl = inject("pgUrl");
  it.skipIf(!pgUrl)("uses Postgres when SWARM_BOARD_DATABASE_URL is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-bin-"));
    dirs.push(dir);
    const sb = sbIn(dir, { SWARM_BOARD_DATABASE_URL: pgUrl!, SWARM_BOARD_PG_SCHEMA: `cli_${Date.now()}` });
    await sb("orgs", "create", "--key", "EX", "--name", "Example");
    await sb("tasks", "create", "--title", "shared");
    expect((await sb("tasks", "list")).stdout).toBe("EX-1\tTriage\tshared\n");
    expect(existsSync(join(dir, "state"))).toBe(false);
  });

  it("prints usage and exits 1 for an unknown command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-bin-"));
    dirs.push(dir);
    const r = await sbIn(dir)("nope");
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/usage:[\s\S]*sb tasks list/);
  });

  it.each([[["--help"]], [["-h"]], [["tasks", "list", "--help"]], [["ask", "-h"]]])("prints help for %j without opening the ledger", async (args) => {
    const dir = mkdtempSync(join(tmpdir(), "sb-bin-"));
    dirs.push(dir);
    const r = await sbIn(dir)(...args);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/sb (tasks list|ask)/);
    expect(existsSync(join(dir, "state"))).toBe(false);
  });

  it("creates a new ledger readable and writable by its owner only, and leaves an existing one's mode alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-bin-"));
    dirs.push(dir);
    const sb = sbIn(dir);
    const db = join(dir, "state", "board.db");
    expect((await sb("orgs", "create", "--key", "EX", "--name", "Example")).code).toBe(0);
    expect(statSync(db).mode & 0o777).toBe(0o600);
    chmodSync(db, 0o640);
    expect((await sb("tasks", "list")).code).toBe(0);
    expect(statSync(db).mode & 0o777).toBe(0o640);
  });
});
