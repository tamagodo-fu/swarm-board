// `pnpm test` takes its turn (globalSetup in vitest.config.ts): one full run at a time on this machine, whatever the
// checkout. Several agents' full runs at once are slower than the same runs one after another, and tests that start
// processes then run out of time. A package's tests run on their own do not wait.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export default async function takeTurn(): Promise<() => void> {
  // An SQLite lock: the system lets go of it when the run ends, also when it is killed.
  const turn = new DatabaseSync(join(tmpdir(), "swarm-board-test-turn.db"));
  for (let waited = 0; ; waited++) {
    try {
      turn.exec("BEGIN EXCLUSIVE");
      return () => turn.close();
    } catch (e) {
      if (!(e instanceof Error && e.message.includes("locked"))) throw e;
    }
    if (waited % 60 === 0) console.log(`waiting for another full test run on this machine to end (${waited} s)`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}
