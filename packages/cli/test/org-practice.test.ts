// `sb org practice`: each org is written out and read in in a temporary folder, to know that it could move today.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_ORGS, openSqliteStore, type Store } from "@swarm-board/core";
import { addTaskFile, openStoreFromEnv, runCli } from "../src/index.ts";
import type { Practice } from "../src/org-practice.ts";

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith("sb-org-practice-"));

/** Two orgs in a ledger each. */
async function board() {
  const root = mkdtempSync(join(tmpdir(), "sb-practice-test-"));
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, "state");
  mkdirSync(join(stateDir, "ledgers"), { recursive: true });
  const env: Record<string, string> = { SWARM_BOARD_DB: join(stateDir, "board.db"), SWARM_BOARD_STATE_DIR: stateDir, SWARM_BOARD_ORGS_DIR: join(root, "orgs") };
  for (const key of ["EX", "FX"]) {
    const s = await openSqliteStore(join(stateDir, "ledgers", `${key}.db`));
    const org = await s.createOrg({ key, name: `Org ${key}` });
    const t = await s.createTask(org.id, { title: `${key} one` });
    await s.createTask(org.id, { title: `${key} two` });
    await s.close();
    addTaskFile(stateDir, t.id, "note.txt", Buffer.from("a note"));
  }
  writeFileSync(join(stateDir, "ledgers.json"), JSON.stringify({ orgs: { EX: "ledgers/EX.db", FX: "ledgers/FX.db" }, entry: "ledgers/all.db" }));
  await (await openSqliteStore(join(stateDir, "ledgers", "all.db"))).close();
  const whole = await openStoreFromEnv(env);
  await whole.addOrgMessage((await whole.getOrg(ALL_ORGS))!.id, { author: "you", body: "EX-1 は?" });
  await whole.close();
  const sb = async (argv: string[], extra: Record<string, string> = {}) => {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, { store: undefined as unknown as Store, env: { ...env, ...extra }, stdout: (s: string) => (stdout += s), stderr: (s: string) => (stderr += s), readStdin: async () => "" });
    return { code, stdout, stderr };
  };
  return { stateDir, env, sb };
}

describe("sb org practice", () => {
  it("moves the org into a temporary folder and back out of sight, says that nothing differs, and keeps the record", async () => {
    const { stateDir, sb } = await board();
    const before = leftovers();
    const table = readFileSync(join(stateDir, "ledgers.json"), "utf8");

    const r = await sb(["org", "practice", "EX", "--json"]);

    expect(r.stderr).toBe("");
    const [practice] = JSON.parse(r.stdout) as Practice[];
    expect(practice).toMatchObject({ key: "EX", problems: [], tasks: 2, lastTask: 2, files: { state: 2 } }); // the file and what it is called
    expect(practice!.credentials.length).toBeGreaterThan(0);
    const kept = readFileSync(join(stateDir, "org-practice", "EX.jsonl"), "utf8").trim().split("\n");
    expect(kept.map((l) => JSON.parse(l) as Practice)).toEqual([practice]);
    // Nothing is left of the copy, and the board is as it was.
    expect(leftovers()).toEqual(before);
    expect(readFileSync(join(stateDir, "ledgers.json"), "utf8")).toBe(table);
    expect(r.code).toBe(0);
  });

  it("does every org on this machine and the conversation over them when none is named", async () => {
    const { sb } = await board();
    const all = JSON.parse((await sb(["org", "practice", "--json"])).stdout) as Practice[];
    expect(all.map((p) => [p.key, p.problems])).toEqual([["EX", []], ["FX", []], ["ALL", []]]);
  });

  it("says what stops an org from moving, goes on with the next, and ends with an error", async () => {
    const { stateDir, sb } = await board();
    const dir = join(stateDir, "files", readdirSync(join(stateDir, "files"))[0]!);
    const broken = join(dir, readdirSync(dir)[0]!);
    chmodSync(broken, 0o000);
    undo.push(() => chmodSync(broken, 0o600));

    const r = await sb(["org", "practice", "--json"]);

    const all = JSON.parse(r.stdout) as Practice[];
    expect(all.map((p) => p.key)).toEqual(["EX", "FX", "ALL"]);
    expect(all.flatMap((p) => p.problems)).toEqual([expect.stringContaining("EACCES")]);
    expect(r.code).toBe(1);
  });

  it("is the person's and the runner's, not an agent's: it reads whole ledgers", async () => {
    const { sb } = await board();
    expect((await sb(["org", "practice"], { SWARM_BOARD_AGENT: "claude-code" })).stderr).toContain("human");
  });
});
