// Which resident processes use a state folder: each leaves <stateDir>/resident/<name>.<pid> as it starts, so that
// restoring can refuse while one is alive, even when the ledger itself is gone or too damaged to ask.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ResidentName = "server" | "runner" | "slack" | "ledger";

const folder = (stateDir: string) => join(stateDir, "resident");

/** Returns the removal of the mark; a process that dies without it leaves a mark nothing counts. */
export function markResident(stateDir: string, name: ResidentName): () => void {
  mkdirSync(folder(stateDir), { recursive: true });
  // Marks of ended processes go: their pids are reused one day, by something else.
  for (const m of marks(stateDir)) if (!alive(m.pid)) rmSync(m.path, { force: true });
  const mark = join(folder(stateDir), `${name}.${process.pid}`);
  writeFileSync(mark, "");
  return () => rmSync(mark, { force: true });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function marks(stateDir: string): Array<{ name: string; pid: number; path: string }> {
  let files: string[];
  try {
    files = readdirSync(folder(stateDir));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return files.flatMap((f) => {
    const m = /^(\w+)\.(\d+)$/.exec(f);
    return m ? [{ name: m[1]!, pid: Number(m[2]), path: join(folder(stateDir), f) }] : [];
  });
}

/** The marked processes still alive, as "runner (pid 123) [its mark file]". */
export function liveResidents(stateDir: string): string[] {
  return marks(stateDir).filter((m) => alive(m.pid)).map((m) => `${m.name} (pid ${m.pid}) [${m.path}]`);
}
