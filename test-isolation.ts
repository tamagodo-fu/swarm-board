// Every package's tests run with this first (setupFiles in packages/*/vitest.config.ts; scripts/check-test-isolation.ts
// fails a config without it). A test, or a process it starts, never reaches the person's own ledger, state folder,
// orgs or ~/.claude:
// - HOME is a fresh folder, so the defaults under ~ (~/.local/state/swarm-board, ~/.claude, ~/.ssh) are throwaway.
// - SWARM_BOARD_DB points where no ledger can be made: a test that opens a ledger without giving its own fails
//   with this path in the error. Give it a temp one (mkdtemp + board.db), as test/support.ts in each package does.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "sb-test-home-"));
process.env.HOME = home;
process.env.SWARM_BOARD_DB = "/swarm-board-tests-must-give-their-own-SWARM_BOARD_DB/board.db";
process.env.SWARM_BOARD_STATE_DIR = join(home, ".local/state/swarm-board");
process.env.SWARM_BOARD_ORGS_DIR = join(home, "orgs");
for (const name of ["SWARM_BOARD_DATABASE_URL", "SWARM_BOARD_PG_SCHEMA", "SWARM_BOARD_ONLY_ORG", "SWARM_BOARD_TASK", "SWARM_BOARD_RUN", "SWARM_BOARD_AGENT", "SWARM_BOARD_AGENT_PORT", "SWARM_BOARD_LEDGER_COMMAND", "HERDR_ENV", "HERDR_PANE_ID"]) {
  delete process.env[name];
}
