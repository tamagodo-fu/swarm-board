// Which ledger the environment points at: the one rule server, CLI, runner, guard and Slack bot share.
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerFromEnv } from "../src/index.ts";
import { sshArgs } from "../src/open.ts";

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

  it("reaches a ledger on another machine over ssh, with `sb ledger-serve` there unless told otherwise", () => {
    expect(ledgerFromEnv({ SWARM_BOARD_DB: "ssh://me@board-host" })).toEqual({ kind: "ssh", host: "me@board-host", command: "sb ledger-serve" });
    expect(ledgerFromEnv({ SWARM_BOARD_DB: "ssh://board-host/", SWARM_BOARD_LEDGER_COMMAND: "~/.local/bin/sb ledger-serve" })).toEqual({
      kind: "ssh",
      host: "board-host",
      command: "~/.local/bin/sb ledger-serve",
    });
  });

  it("runs nothing there but a ledger server, whatever the variable says", () => {
    expect(() => sshArgs({ kind: "ssh", host: "board-host", command: "bash -c id" })).toThrow(/ledger-serve/);
    // A "host" that ssh would read as an option (-oProxyCommand=…).
    expect(() => sshArgs({ kind: "ssh", host: "-oProxyCommand=id", command: "sb ledger-serve" })).toThrow(/not a host/);
  });

  it("asks ssh never to prompt, to notice a dead link, and to share one connection between calls", () => {
    const args = sshArgs({ kind: "ssh", host: "board-host", command: "sb ledger-serve" });
    expect(args.slice(-2)).toEqual(["board-host", "sb ledger-serve"]);
    for (const o of ["BatchMode=yes", "ServerAliveInterval=10", "ControlMaster=auto", "ControlPersist=10m"]) expect(args).toContain(o);
    // Under ~/.ssh: a socket path under the state folder can pass the 104 bytes macOS allows.
    expect(args).toContain(`ControlPath=${join(homedir(), ".ssh", "sb-%C")}`);
  });
});
