import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { addTaskFile, resumeOrFresh } from "@swarm-board/cli";
import { createRunner } from "../src/index.ts";
import { lastAgentText } from "../src/run-outputs.ts";
import { launchScripts, mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const runnerFor = (w: World) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now });
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
/** The session as Claude Code keeps it for the folder. */
const claudeSession = (w: World, cwd: string, id: string) =>
  put(join(w.home, ".claude", "projects", realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`), "");

/** One run, submitted and sent back with feedback. */
async function sentBack(w: World, delegate: string) {
  const dir = mkProject(w.home, "src", "legal-app");
  const t = await w.todo({ delegate });
  const runner = runnerFor(w);
  await runner.tick();
  await w.store.comment(t.id, "前からあるコメント");
  const first = (await w.store.getTask(t.id))!.runs[0]!;
  return {
    dir,
    t,
    runner,
    first,
    async sendBack() {
      await w.store.submitForReview(t.id, delegate, { output: { body: "v1" } });
      w.clock.advance(60_000);
      await w.store.act(t.id, "reject", { comment: "対象が違う" });
    },
  };
}

describe("runner: a task that starts again resumes the earlier session", () => {
  it("claude: --resume with the earlier id, only what is new, with the guard and model given again", async () => {
    const w = await world();
    const { dir, t, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!);
    w.clock.advance(60_000);
    await sendBack();
    addTaskFile(stateDir(w), t.id, "new.csv", Buffer.from("a"), w.clock.now);

    await runner.tick();

    const [resume, fresh] = launchScripts(w).at(-1)!.split(" || ");
    expect(resume).toContain(`claude --resume ${first.sessionId}`);
    expect(resume).toContain("--settings");
    expect(resume).toContain("--model");
    expect(resume).toContain("対象が違う");
    expect(resume).toContain("new.csv");
    expect(resume).not.toContain("Read it first");
    expect(resume).not.toContain("sb rules search");
    // the fallback is an ordinary new session
    expect(fresh).toContain("--session-id");
    expect(fresh).toContain("Read it first");

    const runs = (await w.store.getTask(t.id))!.runs;
    expect(runs).toHaveLength(2);
    expect(runs[1]!.sessionId).toBe(first.sessionId);
    expect(runs[1]!.id).not.toBe(first.id);
  });

  it("starts a new session when the session file is gone", async () => {
    const w = await world();
    const { runner, sendBack } = await sentBack(w, "claude-code");
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).not.toContain("--resume");
  });

  it("starts a new session when the agent changed", async () => {
    const w = await world();
    const { dir, t, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!);
    await sendBack();
    await w.store.updateTask(t.id, { delegate: "grok" });
    await runner.tick();
    expect(launchScripts(w).at(-1)).toContain("grok --session-id");
    expect(launchScripts(w).at(-1)).not.toContain("--resume");
  });

  it("starts a new session when the folder changed", async () => {
    const w = await world();
    const { dir, t, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!);
    claudeSession(w, mkProject(w.home, "src", "web-app"), first.sessionId!);
    await sendBack();
    await w.store.updateTask(t.id, { project: "web-app" });
    await runner.tick();
    expect(launchScripts(w).at(-1)).not.toContain("--resume");
  });

  it("grok: --resume with the earlier id", async () => {
    const w = await world();
    const { dir, runner, first, sendBack } = await sentBack(w, "grok");
    mkdirSync(join(w.home, ".grok", "sessions", encodeURIComponent(realpathSync(dir)), first.sessionId!), { recursive: true });
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).toContain(`grok --resume ${first.sessionId} -- `);
  });

  it("codex: finds the id in its session files and resumes it", async () => {
    const w = await world();
    const { dir, t, runner, first, sendBack } = await sentBack(w, "codex");
    const id = "01a22a69-aeac-79a1-affb-adee2c24d2b5";
    const meta = { type: "session_meta", payload: { id, cwd: dir, source: "cli", timestamp: first.startedAt } };
    const user = { type: "response_item", payload: { role: "user", content: [{ type: "input_text", text: `You are working on swarm-board task ${t.identifier}: x` }] } };
    put(join(w.home, ".codex", "sessions", "2026", "11", "22", `rollout-${id}.jsonl`), `${JSON.stringify(meta)}\n${JSON.stringify(user)}\n`);
    await sendBack();
    await runner.tick();
    const script = launchScripts(w).at(-1)!;
    expect(script).toMatch(new RegExp(`codex resume -c .* -- ${id} `));
    expect(script).toContain("SWARM_BOARD_RUN");
    expect((await w.store.getTask(t.id))!.runs[1]!.sessionId).toBe(id);
  });

  it("records the new session's id when the pane's resume failed", async () => {
    const w = await world();
    const { dir, t, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!);
    await sendBack();
    await runner.tick();
    const script = launchScripts(w).at(-1)!;
    const run = (await w.store.getTask(t.id))!.runs[1]!;
    put(join(stateDir(w), "sessions", `${run.id}.fell-back`), "");

    await runner.tick();

    const id = (await w.store.getTask(t.id))!.runs[1]!.sessionId!;
    expect(id).not.toBe(first.sessionId);
    expect(script).toContain(`--session-id ${id}`);
  });

  it("the script falls back only when the resume fails", async () => {
    const w = await world();
    const sh = (resume: string) => {
      const marker = join(w.fakes.root, `marker-${resume}`);
      const out = execFileSync("sh", ["-c", resumeOrFresh(resume, "echo fresh", marker)], { encoding: "utf8" });
      return { out: out.trim(), fell: existsSync(marker) };
    };
    expect(sh("false")).toEqual({ out: "fresh", fell: true });
    expect(sh("true")).toEqual({ out: "", fell: false });
  });

  it("does not take an earlier run's words as this run's final output", async () => {
    const w = await world();
    const id = "00000000-0000-4000-8000-000000000009";
    const projects = join(w.home, ".claude", "projects");
    put(join(projects, "p", `${id}.jsonl`), JSON.stringify({ type: "assistant", timestamp: "2026-11-22T08:00:00.000Z", message: { content: [{ type: "text", text: "前の run" }] } }));
    expect(lastAgentText(projects, id, "2026-11-22T09:00:00.000Z")).toBeNull();
    expect(lastAgentText(projects, id, "2026-11-22T07:00:00.000Z")).toBe("前の run");
  });
});
