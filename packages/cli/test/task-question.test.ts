// A question about a submitted task is answered by a copy of the agent's conversation, and the task stays put.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { askAboutTask } from "../src/task-question.ts";
import { ATT, board, DEF } from "./support.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const ANSWER = "提出した理由は、定義の 2 行目を満たすためです。";

interface Call {
  args: string[];
  cwd: string;
  vars: Record<string, string>;
}

/** A fake `claude` that logs argv, folder and variables as a JSON line and prints a canned `--output-format json` reply. */
function fakeClaude(exitCode = 0) {
  const root = mkdtempSync(join(tmpdir(), "sb-ask-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = join(root, "calls.jsonl");
  const script = [
    `#!${process.execPath}`,
    `require("fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), vars: process.env }) + "\\n");`,
    `if (${exitCode}) { console.error("No conversation found"); process.exit(${exitCode}); }`,
    `console.log(JSON.stringify([{ type: "result", result: ${JSON.stringify(ANSWER)}, session_id: "99999999-0000-0000-0000-000000000000" }]));`,
  ].join("\n");
  writeFileSync(join(bin, "claude"), script);
  chmodSync(join(bin, "claude"), 0o755);
  const calls = () => readFileSync(log, { encoding: "utf8", flag: "a+" }).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call);
  return { bin, calls };
}

async function inReview(opts: { session?: string | null; exitCode?: number } = {}) {
  const fake = fakeClaude(opts.exitCode);
  const state = mkdtempSync(join(tmpdir(), "sb-ask-state-"));
  const work = mkdtempSync(join(tmpdir(), "sb-ask-work-"));
  // What the agent's pane had, and what the person's shell has: the copy must get none of the task's variables.
  const vars = { PATH: `${fake.bin}:/usr/bin:/bin`, HOME: "/nonexistent", SWARM_BOARD_STATE_DIR: state, SWARM_BOARD_TASK: "x", SWARM_BOARD_RUN: "y", SWARM_BOARD_AGENT: "claude-code", ANTHROPIC_API_KEY: "k" };
  const person = { PATH: vars.PATH, HOME: vars.HOME, SWARM_BOARD_STATE_DIR: state };
  const b = await board(person);
  const t = await b.store.createTask(b.org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
  const { run } = await b.store.claimTask(t.id, { agent: "claude-code", sessionId: opts.session === undefined ? SESSION : opts.session });
  mkdirSync(join(state, "sessions"), { recursive: true });
  writeFileSync(join(state, "sessions", `${run.id}.json`), JSON.stringify({ cwd: work, confined: false }));
  await b.store.submitForReview(t.id, "claude-code", { output: { body: "出しました" } }, { runId: run.id });
  const ask = async (question: string, env = vars) => askAboutTask({ store: b.store, task: (await b.store.getTask(t.id))!, question, stateDir: state, env });
  return { ...b, t, run, fake, work, state, vars, ask };
}

describe("asking about a submitted task", () => {
  it("puts the question and the answer in the history and leaves state, lease and runs as they were", async () => {
    const w = await inReview();
    const before = (await w.store.getTask(w.t.id))!;
    expect(before.state.name).toBe("In Review");

    const r = await w.ask("なぜ commit を 1 つにした?", { ...w.vars, ANTHROPIC_API_KEY: "" });

    expect(r.answer).toBe(ANSWER);
    const after = (await w.store.getTask(w.t.id))!;
    expect(after.state.name).toBe("In Review");
    expect(after.version).toBe(before.version);
    expect(after.lease).toEqual(before.lease);
    expect(after.runs).toEqual(before.runs);
    const said = (await w.store.listEvents(w.t.id)).filter((e) => e.type === "comment").slice(-2);
    expect(said.map((e) => e.actor.kind)).toEqual(["human", "agent"]);
    expect(said[0]!.body).toContain("なぜ commit を 1 つにした?");
    expect(said[1]!.body).toContain(ANSWER);
  });

  it("forks the submitted session in its own folder, with no tools and none of the run's variables", async () => {
    const w = await inReview();

    await w.ask("q", { ...w.vars, ANTHROPIC_API_KEY: "" });

    const [call] = w.fake.calls();
    expect(call!.args).toEqual(expect.arrayContaining(["-p", "--resume", SESSION, "--fork-session", "--no-session-persistence", "--strict-mcp-config"]));
    expect(call!.args[call!.args.indexOf("--tools") + 1]).toBe("");
    expect(JSON.parse(call!.args[call!.args.indexOf("--mcp-config") + 1]!)).toEqual({ mcpServers: {} });
    expect(realpathSync(call!.cwd)).toBe(realpathSync(w.work));
    for (const k of ["SWARM_BOARD_TASK", "SWARM_BOARD_RUN", "SWARM_BOARD_AGENT"]) expect(call!.vars[k]).toBeUndefined();
  });

  it("refuses a key that would bill the API, before asking anything", async () => {
    const w = await inReview();
    await expect(w.ask("q")).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(w.fake.calls()).toEqual([]);
  });

  it("refuses a task that is not in review, before asking anything", async () => {
    const w = await inReview();
    await w.store.move(w.t.id, "In Progress");
    await expect(w.ask("q", { ...w.vars, ANTHROPIC_API_KEY: "" })).rejects.toThrow(/In Review/);
    expect(w.fake.calls()).toEqual([]);
  });

  it("says so, and writes nothing, when the run has no session to copy", async () => {
    const w = await inReview({ session: null });
    const n = (await w.store.listEvents(w.t.id)).length;
    await expect(w.ask("q", { ...w.vars, ANTHROPIC_API_KEY: "" })).rejects.toThrow(/session/);
    expect((await w.store.listEvents(w.t.id)).length).toBe(n);
  });

  it("writes nothing when claude cannot open the conversation", async () => {
    const w = await inReview({ exitCode: 1 });
    const n = (await w.store.listEvents(w.t.id)).length;
    await expect(w.ask("q", { ...w.vars, ANTHROPIC_API_KEY: "" })).rejects.toThrow(/No conversation found/);
    expect((await w.store.listEvents(w.t.id)).length).toBe(n);
  });

  it("is `sb tasks ask EX-1 \"…\"`", async () => {
    const w = await inReview();
    const r = await w.sb(["tasks", "ask", w.t.identifier, "何を確かめた?"]);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(ANSWER);
  });
});
