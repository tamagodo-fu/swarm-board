import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { addTaskFile, resumeOrFresh } from "@swarm-board/cli";
import { createRunner } from "../src/index.ts";
import { lastAgentText } from "../src/run-outputs.ts";
import { cursorGuard, launchScripts, mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const runnerFor = (w: World, extra: { agentGuide?: string; orgsDir?: string } = {}) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now, ...extra });
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
/** The session as Claude Code keeps it for the folder. */
const claudeSession = (w: World, cwd: string, id: string, text = "") =>
  put(join(w.home, ".claude", "projects", realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`), text);
/** The account Claude Code is signed in with, and a transcript's line that says whose session it is. */
const signedIn = (w: World, accountUuid: string) => put(join(w.home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid, organizationUuid: `org-of-${accountUuid}` } }));
const ownedBy = (accountUuid: string) => `${JSON.stringify({ type: "session-owner", accountUuid, organizationUuid: `org-of-${accountUuid}` })}\n`;

/** One run, submitted and sent back with feedback. */
async function sentBack(w: World, delegate: string, extra: Parameters<typeof runnerFor>[1] = {}) {
  const dir = mkProject(w.home, "src", "legal-app");
  const t = await w.todo({ delegate });
  const runner = runnerFor(w, extra);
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

  it("names the guide files that changed since its last run, to be read again", async () => {
    const w = await world();
    const agentGuide = join(w.fakes.root, "guide", "SKILL.md");
    const orgsDir = join(w.fakes.root, "orgs");
    const extra = join(orgsDir, "ex", "skills", "swarm-board-work", "SKILL.md");
    const instructions = join(orgsDir, "ex", "instructions.md");
    const writtenAt = (path: string, at: Date) => {
      put(path, "---\nname: swarm-board-work\n---\n\ntext\n");
      utimesSync(path, at, at);
    };
    const before = new Date(w.clock.now.getTime() - 3_600_000);
    for (const f of [agentGuide, extra, instructions]) writtenAt(f, before);
    const { dir, runner, first, sendBack } = await sentBack(w, "claude-code", { agentGuide, orgsDir });
    claudeSession(w, dir, first.sessionId!);
    w.clock.advance(60_000);
    for (const f of [agentGuide, extra]) writtenAt(f, w.clock.now);
    await sendBack();

    await runner.tick();

    const [resume] = launchScripts(w).at(-1)!.split(" || ");
    expect(resume).toContain("read them again");
    expect(resume).toContain(agentGuide);
    expect(resume).toContain(extra);
    expect(resume).not.toContain(instructions);
  });

  it("says the way of working is unchanged when no guide file changed", async () => {
    const w = await world();
    const agentGuide = join(w.fakes.root, "guide", "SKILL.md");
    put(agentGuide, "guide\n");
    const before = new Date(w.clock.now.getTime() - 3_600_000);
    utimesSync(agentGuide, before, before);
    const { dir, runner, first, sendBack } = await sentBack(w, "claude-code", { agentGuide });
    claudeSession(w, dir, first.sessionId!);
    await sendBack();

    await runner.tick();

    const [resume] = launchScripts(w).at(-1)!.split(" || ");
    expect(resume).toContain("claude --resume");
    expect(resume).toContain("How to work on it is unchanged");
    expect(resume).not.toContain("read them again");
  });

  it("starts a new session when the session file is gone", async () => {
    const w = await world();
    const { runner, sendBack } = await sentBack(w, "claude-code");
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).not.toContain("--resume");
  });

  // Claude Code holds such a resume at "This session belongs to another account", and nobody answers in the pane.
  it("claude: starts a new session when the earlier one belongs to an account that is no longer signed in", async () => {
    const w = await world();
    const { dir, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!, ownedBy("account-a"));
    signedIn(w, "account-b");
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).not.toContain("--resume");
  });

  it("claude: resumes a session whose latest owner is the signed-in account", async () => {
    const w = await world();
    const { dir, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!, ownedBy("account-a") + ownedBy("account-b"));
    signedIn(w, "account-b");
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).toContain(`claude --resume ${first.sessionId}`);
  });

  it("claude: resumes as before when the signed-in account cannot be read", async () => {
    const w = await world();
    const { dir, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!, ownedBy("account-a"));
    mkdirSync(join(w.home, ".claude.json")); // there, and reading it fails
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).toContain(`claude --resume ${first.sessionId}`);
  });

  it("starts a new session when the agent changed", async () => {
    const w = await world();
    const { dir, t, runner, first, sendBack } = await sentBack(w, "claude-code");
    claudeSession(w, dir, first.sessionId!);
    await sendBack();
    await w.store.updateTask(t.id, { delegate: "grok" });
    cursorGuard(w.home);
    await runner.tick();
    expect(launchScripts(w).at(-1)).toContain("cursor-agent --model grok-4.7-high");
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

  it("grok: runs in the Cursor CLI, which starts anew each run", async () => {
    const w = await world();
    cursorGuard(w.home);
    const { runner, first, sendBack } = await sentBack(w, "grok");
    expect(first.sessionId).toBeFalsy();
    await sendBack();
    await runner.tick();
    expect(launchScripts(w).at(-1)).not.toContain("--resume");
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
