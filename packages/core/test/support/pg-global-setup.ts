// Starts a throwaway Postgres cluster in a temp folder (initdb + pg_ctl from PATH).
// If it cannot start, Postgres tests are skipped and the reason is printed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    pgUrl: string | null;
    pgSkipReason: string | null;
  }
}

export default async function setup(project: TestProject) {
  const dir = mkdtempSync(join(tmpdir(), "swarm-board-pg-"));
  const data = join(dir, "data");
  const port = 20000 + Math.floor(Math.random() * 20000);
  try {
    execFileSync("initdb", ["-D", data, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--no-locale"], { stdio: "pipe" });
    execFileSync(
      "pg_ctl",
      ["-D", data, "-l", join(dir, "log.txt"), "-w", "-o", `-p ${port} -k ${dir} -c listen_addresses=''`, "start"],
      { stdio: "pipe" },
    );
  } catch (e) {
    const reason = `could not start a local Postgres (initdb/pg_ctl): ${(e as Error).message.split("\n")[0]}`;
    console.warn(`[pg] SKIP Postgres tests: ${reason}`);
    project.provide("pgUrl", null);
    project.provide("pgSkipReason", reason);
    rmSync(dir, { recursive: true, force: true });
    return;
  }
  project.provide("pgUrl", `postgresql://postgres@localhost:${port}/postgres?host=${encodeURIComponent(dir)}`);
  project.provide("pgSkipReason", null);
  return () => {
    try {
      execFileSync("pg_ctl", ["-D", data, "-m", "immediate", "stop"], { stdio: "pipe" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}
