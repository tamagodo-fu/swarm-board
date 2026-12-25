// `sb ledger-serve`: the ledger's machine answers store calls on stdin/stdout for `sb` on another machine.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { connectStore, openSqliteStore } from "@swarm-board/core";
import * as ops from "../src/ops.ts";
import { ledgerServe } from "../src/ledger-serve.ts";
import { listRemoteComments } from "../src/remote-comments.ts";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "sb-ledger-serve-"));
  dirs.push(d);
  return d;
};

describe("sb ledger-serve", () => {
  it("answers store calls on the ledger the environment names, and marks itself as using it", async () => {
    const dir = tmp();
    const db = join(dir, "board.db");
    const made = await openSqliteStore(db);
    await made.createOrg({ key: "EX", name: "Example" });
    await made.close();
    const up = new PassThrough();
    const down = new PassThrough();
    const serving = ledgerServe({ SWARM_BOARD_DB: db, SWARM_BOARD_STATE_DIR: dir }, up, down);
    const client = connectStore(() => ({ readable: down, writable: up, end: () => up.end() }), { where: "test" });
    expect((await client.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
    expect(readdirSync(join(dir, "resident"))).toEqual([`ledger.${process.pid}`]);
    await client.close();
    await serving;
    expect(readdirSync(join(dir, "resident"))).toEqual([]);
  });

  it("leaves the runner here a note of what the person says on a task, and of no other comment", async () => {
    const dir = tmp();
    const db = join(dir, "board.db");
    const made = await openSqliteStore(db);
    const org = await made.createOrg({ key: "EX", name: "Example" });
    const task = await made.createTask(org.id, { title: "a task" });
    await made.close();
    const up = new PassThrough();
    const down = new PassThrough();
    const serving = ledgerServe({ SWARM_BOARD_DB: db, SWARM_BOARD_STATE_DIR: dir }, up, down);
    const client = connectStore(() => ({ readable: down, writable: up, end: () => up.end() }), { where: "test" });

    const said = await client.comment(task.id, "use the 11/12 thread");
    await client.comment(task.id, "done so far", { kind: "agent", name: "codex" });
    await client.comment(task.id, "priority 3 → 1", undefined, { keepSend: true });
    await ops.snooze({ store: client } as ops.OpsContext, task.id, false, "later, after lunch");
    await ops.snooze({ store: client } as ops.OpsContext, task.id, true, "not later after all");
    await client.comment(task.id, "said last week", { kind: "human", name: "you" }, { createdAt: "2026-11-01T00:00:00.000Z" });
    await client.close();
    await serving;

    expect(listRemoteComments(dir)).toEqual([{ id: said.id, seq: said.seq, taskId: task.id, text: "use the 11/12 thread", at: said.createdAt, revokedSend: false }]);
  });

  it("never makes a ledger: a wrong path on that machine must not look like an empty board", async () => {
    const dir = tmp();
    await expect(ledgerServe({ SWARM_BOARD_DB: join(dir, "board.db"), SWARM_BOARD_STATE_DIR: dir }, new PassThrough(), new PassThrough())).rejects.toThrow(/no ledger at/);
  });

  it("is the person's: refused where an agent runs, and not passed on to a third machine", async () => {
    const dir = tmp();
    await expect(ledgerServe({ SWARM_BOARD_DB: join(dir, "board.db"), SWARM_BOARD_AGENT: "codex" }, new PassThrough(), new PassThrough())).rejects.toThrow(/agent/);
    await expect(ledgerServe({ SWARM_BOARD_DB: "ssh://elsewhere" }, new PassThrough(), new PassThrough())).rejects.toThrow(/another machine/);
  });
});
