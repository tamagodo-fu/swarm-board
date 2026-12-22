// Which resident processes use a state folder: each leaves <stateDir>/resident/<name>.<pid> as it starts, so that
// restoring can refuse while one is alive, even when the ledger itself is gone or too damaged to ask.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ResidentName = "server" | "runner" | "slack" | "ledger";

const folder = (stateDir: string) => join(stateDir, "resident");

/** Returns the removal of the mark; a process that dies without it leaves a mark nothing counts. */
export function markResident(stateDir: string, name: ResidentName): () => void {
  mkdirSync(folder(stateDir), { recursive: true });
  // Marks of ended processes go: their pids are reused one day, by something else.
  for (const m of marks(stateDir)) if (!alive(m)) rmSync(m.path, { force: true });
  const mark = join(folder(stateDir), `${name}.${process.pid}`);
  writeFileSync(mark, "");
  return () => rmSync(mark, { force: true });
}

interface Mark {
  name: string;
  pid: number;
  path: string;
}

/** What `ps` says of a start may be off by some seconds. */
const START_SLACK_MS = 60_000;

/** Whether the process that left the mark still runs. In doubt it does. */
function alive({ pid, path }: Mark): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  try {
    // A process marks itself after it starts: one that started after the mark is another, with the pid of an ended one.
    const started = Date.parse(execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }));
    return !(started > statSync(path).mtimeMs + START_SLACK_MS);
  } catch {
    return true;
  }
}

function marks(stateDir: string): Mark[] {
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
  return marks(stateDir).filter(alive).map((m) => `${m.name} (pid ${m.pid}) [${m.path}]`);
}
