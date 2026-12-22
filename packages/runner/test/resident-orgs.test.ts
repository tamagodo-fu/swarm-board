// The real runner process, resident, on a board whose table gives each org a ledger: the weekly practice runs beside its
// ticks, and an org the table sends to another machine is left to the runner there.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_ORGS } from "@swarm-board/core";
import { board, DEF, mkProject, type Board } from "./support.ts";

const SB = join(import.meta.dirname, "../../cli/src/bin.ts");
const RUNNER = join(import.meta.dirname, "../bin/sb-runner.ts");

const practised = (b: Board) => {
  const dir = join(b.stateDir, "org-practice");
  return existsSync(dir) ? readdirSync(dir).map((n) => n.replace(".jsonl", "")).sort() : [];
};

/** Runs the resident runner until `enough` says so, then stops it; returns its log. */
async function resident(b: Board, enough: () => boolean): Promise<string> {
  const child = spawn(process.execPath, [RUNNER], { env: { ...b.env, SWARM_BOARD_RUNNER_INTERVAL_MS: "200" }, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.on("data", (d: Buffer) => (log += d));
  const closed = new Promise((ok) => child.on("close", ok));
  try {
    await expect.poll(enough, { timeout: 45_000, interval: 100, message: "the runner did not get there" }).toBe(true);
  } finally {
    child.kill("SIGTERM");
    await closed;
  }
  return log;
}

describe("the resident runner of a board with a ledger per org", { timeout: 60_000 }, () => {
  it("practises the move of every org and of the conversation over them, and finds nothing missing", async () => {
    const b = await board("a ledger per org");
    const log = await resident(b, () => practised(b).length === 4);

    expect(practised(b)).toEqual([ALL_ORGS, "EX", "FX", "GX"]);
    for (const key of practised(b)) expect(JSON.parse(readFileSync(join(b.stateDir, "org-practice", `${key}.jsonl`), "utf8"))).toMatchObject({ key, problems: [] });
    expect(log).not.toContain("practice of moving");
  });

  it("leaves an org on another machine to the runner there, and only exchanges that org's files with it", async () => {
    const b = await board("a ledger per org");
    mkProject(b.home, "src", "app");
    for (const key of ["EX", "GX"] as const) await b.store.createTask(b.orgs[key].id, { title: `${key} work`, project: "app", delegate: "claude-code", state: "Todo", definition: DEF });
    const [ex, gx] = [(await b.store.getTask("EX-2"))!.id, (await b.store.getTask("GX-2"))!.id];
    await b.store.close();
    // The other machine: GX's ledger moved there, answered over an `ssh` that runs `sb` in its place.
    const other = join(b.fakes.root, "other");
    mkdirSync(other);
    for (const n of readdirSync(join(b.stateDir, "ledgers")).filter((n) => n.startsWith("gx.db"))) renameSync(join(b.stateDir, "ledgers", n), join(other, n));
    writeFileSync(join(other, "ledgers.json"), JSON.stringify({ orgs: { GX: "gx.db" } }));
    writeFileSync(join(b.stateDir, "ledgers.json"), JSON.stringify({ orgs: { EX: "ledgers/ex.db", FX: "ledgers/fx.db", GX: "ssh://board-host" }, entry: "ledgers/all.db" }));
    const command = (name: string, script: string) => {
      writeFileSync(join(b.fakes.root, "bin", name), `#!/bin/sh\n${script}\n`);
      chmodSync(join(b.fakes.root, "bin", name), 0o755);
    };
    const sent = join(b.fakes.root, "rsync.log");
    command("ssh", `SWARM_BOARD_DB='${other}/board.db' SWARM_BOARD_STATE_DIR='${other}' exec '${process.execPath}' '${SB}' ledger-serve`);
    command("rsync", `echo "$*" >> '${sent}'`);

    const log = await resident(b, () => practised(b).length === 3 && existsSync(sent) && readFileSync(sent, "utf8").trim().split("\n").length >= 3 && b.fakes.herdr().tabs.some((t) => t.label === "EX-2"));

    expect(practised(b)).toEqual([ALL_ORGS, "EX", "FX"]);
    expect(b.fakes.herdr().tabs.map((t) => t.label)).not.toContain("GX-2");
    expect(log).toContain("[GX] the ledger is on board-host: its runner runs this org");
    const files = readFileSync(sent, "utf8");
    expect(files).toContain(`--include=/${gx}/`);
    expect(files).not.toContain(ex);
    expect(log).not.toMatch(/ALERT (practice|could not sync)/);
  });
});
