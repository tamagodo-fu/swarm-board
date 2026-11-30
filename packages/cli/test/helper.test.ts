// `sb helper`: a task's agent starts a helper session beside itself, under the guard, as its own run.
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli, splitSecrets, writeRunVars } from "../src/index.ts";
import { ATT, board, DEF } from "./support.ts";

async function inPane(extraEnv: Record<string, string> = {}) {
  const b = await board();
  const t = await b.store.createTask(b.org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
  const { run } = await b.store.claimTask(t.id, { agent: "claude-code" });
  const state = mkdtempSync(join(tmpdir(), "sb-helper-"));
  writeFileSync(join(state, "claude-settings.json"), "{}");
  const env: Record<string, string> = {
    PATH: "/usr/bin",
    HOME: "/home/someone",
    SWARM_BOARD_STATE_DIR: state,
    SWARM_BOARD_DB: "/x/board.db",
    SWARM_BOARD_TASK: t.id,
    SWARM_BOARD_RUN: run.id,
    SWARM_BOARD_AGENT: "claude-code",
    HERDR_PANE_ID: "w1:p1",
    ...extraEnv,
  };
  // What the runner gave the agent's pane: the helper takes its variables from this record, not from its caller.
  const given = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("SWARM_BOARD_") || k === "PATH"));
  const { open, secret } = splitSecrets(given);
  writeRunVars(state, run.id, open, secret);
  const calls: string[][] = [];
  async function sb(argv: string[], stdin = "") {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      store: b.store,
      env,
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
      readStdin: async () => stdin,
      herdr: async (args) => (calls.push(args), args[1] === "split" ? { result: { pane: { pane_id: "w1:p9" } } } : {}),
    });
    return { code, stdout, stderr };
  }
  const script = (k: string) => readFileSync(join(state, "launch", readdirSync(join(state, "launch")).find((n) => n.includes("helper") && n.endsWith(k))!), "utf8");
  return { ...b, t, run, state, env, calls, sb, script };
}

describe("sb helper", () => {
  it("splits the agent's own pane and starts Claude Code there with the guard's settings, as the same run", async () => {
    const w = await inPane();

    const r = await w.sb(["helper", "claude", "--prompt", "README の誤字を探して", "--model", "sonnet"]);

    expect(r.code).toBe(0);
    expect(r.stdout).toContain("w1:p9");
    const [split, run] = w.calls;
    expect(split!.slice(0, 4)).toEqual(["pane", "split", "w1:p1", "--direction"]);
    for (const kv of [`SWARM_BOARD_TASK=${w.t.id}`, `SWARM_BOARD_RUN=${w.run.id}`, "SWARM_BOARD_AGENT=claude-code", "PATH=/usr/bin"]) expect(split).toContain(kv);
    expect(split!.join(" ")).not.toContain("HOME="); // only the task's variables and PATH
    expect(run!.slice(0, 3)).toEqual(["pane", "run", "w1:p9"]);
    const command = w.script(".sh");
    expect(command).toContain(`--settings ${join(w.state, "claude-settings.json")}`);
    expect(command).toContain("--model sonnet");
    expect(command).toContain("Do not run sb claim");
    expect(command).toContain("README の誤字を探して");
    expect(statSync(join(w.state, "launch", readdirSync(join(w.state, "launch"))[0]!)).mode & 0o077).toBe(0);
  });

  it("hands Codex the task's variables in its own config, and leaves who asked what on the task", async () => {
    const w = await inPane();

    const r = await w.sb(["helper", "codex", "--prompt", "-"], "差分をレビューして");

    expect(r.code).toBe(0);
    expect(w.script(".sh")).toContain(`shell_environment_policy.set.SWARM_BOARD_RUN="${w.run.id}"`);
    const comments = (await w.store.listEvents(w.t.id)).filter((e) => e.type === "comment");
    expect(comments.at(-1)).toMatchObject({ body: expect.stringContaining("helper(codex)を pane w1:p9 で起動: 差分をレビューして"), actor: { kind: "agent", name: "claude-code" } });
  });

  it("keeps a database password out of the command line: the pane reads it from a file it deletes", async () => {
    const w = await inPane({ SWARM_BOARD_DATABASE_URL: "postgres://u:secret@db/x" });

    await w.sb(["helper", "claude", "--prompt", "x"]);

    expect(w.calls.flat().join(" ")).not.toContain("secret@");
    expect(w.calls[1]![3]).toMatch(/^\. '.+\.vars\.sh' && rm -f /);
    expect(w.script(".vars.sh")).toContain("postgres://u:secret@db/x");
  });

  it("takes the variables from the runner's record: a caller cannot loosen the guard or point at another ledger", async () => {
    const w = await inPane();
    Object.assign(w.env, { SWARM_BOARD_SLACK_AUTO_SEND: "1", PATH: "/tmp/evil:/usr/bin" });

    expect((await w.sb(["helper", "claude", "--prompt", "x"])).code).toBe(0);

    const split = w.calls[0]!.join(" ");
    expect(split).not.toContain("SLACK_AUTO_SEND");
    expect(split).toContain("PATH=/usr/bin");

    w.env.SWARM_BOARD_DB = "/tmp/fake.db"; // a ledger where the lease would be checked is not the run's
    expect((await w.sb(["helper", "claude", "--prompt", "x"])).stderr).toMatch(/SWARM_BOARD_DB is not what the runner gave/);
  });

  it("refuses a secret that is not the one the runner gave, a run with no record, and a run that lost the task", async () => {
    const pg = await inPane({ SWARM_BOARD_DATABASE_URL: "postgres://u:secret@db/x" });
    pg.env.SWARM_BOARD_DATABASE_URL = "postgres://u:secret@elsewhere/x";
    expect((await pg.sb(["helper", "claude", "--prompt", "x"])).stderr).toMatch(/not what the runner gave/);

    const w = await inPane();
    rmSync(join(w.state, "launch"), { recursive: true });
    expect((await w.sb(["helper", "claude", "--prompt", "x"])).stderr).toMatch(/no record/);

    const lost = await inPane();
    await lost.store.releaseLease(lost.t.id, "claude-code", "done", { runId: lost.run.id });
    expect((await lost.sb(["helper", "claude", "--prompt", "x"])).stderr).toMatch(/does not hold/);
    expect([...pg.calls, ...w.calls, ...lost.calls]).toEqual([]);
  });

  it("is refused outside a task's pane, without a request, and for an agent it does not know", async () => {
    const w = await inPane({ HERDR_PANE_ID: "" });
    expect((await w.sb(["helper", "claude", "--prompt", "x"])).stderr).toMatch(/agent's herdr pane/);
    w.env.HERDR_PANE_ID = "w1:p1";
    expect((await w.sb(["helper", "claude"])).stderr).toMatch(/say what the helper should do/);
    expect((await w.sb(["helper", "grok", "--prompt", "x"])).stderr).toMatch(/claude or codex/);
    expect(w.calls).toEqual([]);
  });
});
