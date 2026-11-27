// Which ledger the environment points at: the one rule server, CLI, runner, guard and Slack bot share.
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerFromEnv } from "../src/index.ts";

const url = "postgresql://db.invalid/board";

describe("which ledger the environment points at", () => {
  it("prefers SWARM_BOARD_DATABASE_URL over the SQLite path, with its schema", () => {
    expect(ledgerFromEnv({ SWARM_BOARD_DATABASE_URL: url, SWARM_BOARD_DB: "/tmp/board.db", SWARM_BOARD_PG_SCHEMA: "team" })).toEqual({ kind: "postgres", url, schema: "team" });
  });

  it("takes a postgres URL given as SWARM_BOARD_DB, with the same schema rule", () => {
    expect(ledgerFromEnv({ SWARM_BOARD_DB: url, SWARM_BOARD_PG_SCHEMA: "team" })).toEqual({ kind: "postgres", url, schema: "team" });
  });

  it("else uses the SWARM_BOARD_DB file, or one file under the home folder", () => {
    expect(ledgerFromEnv({ SWARM_BOARD_DB: "/tmp/board.db" })).toEqual({ kind: "sqlite", path: "/tmp/board.db" });
    expect(ledgerFromEnv({})).toEqual({ kind: "sqlite", path: join(homedir(), ".local/state/swarm-board/board.db") });
  });
});
