// 2026-11-27: four In Progress panes had stopped working (three on a usage limit, one idle without submitting),
// yet their leases kept being renewed and the 4 slots stayed full for a day.
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRunner } from "../src/index.ts";
import { holdModel } from "../src/model-limits.ts";
import { cursorGuard, DEF, launchScripts, mkProject, world, type World } from "./support.ts";

function runnerFor(w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) {
  return createRunner({
    store: w.store,
    org: "EX",
    env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath },
    stateDir: `${w.fakes.root}/state`,
    now: () => w.clock.now,
    ...extra,
  });
}

async function started(w: World, n = 1, extra: Partial<Parameters<typeof createRunner>[0]> = {}) {
  mkProject(w.home, "src", "legal-app");
  const tasks = [];
  for (let i = 0; i < n; i++) tasks.push(await w.todo({ delegate: "claude-code", title: `task ${i}` }));
  const alerts: string[] = [];
  const runner = runnerFor(w, { onAlert: (m) => alerts.push(m), ...extra });
  await runner.tick();
  return { tasks, runner, alerts };
}

/** The `--model` of each claude the runner launched, in order. */
function launchedModels(w: World): string[] {
  return launchScripts(w).map((script) => /--model '?([a-z]+)/.exec(script)?.[1] ?? "none");
}

/** The pane of the task's running run. */
async function paneOf(w: World, taskId: string): Promise<string> {
  return (await w.store.getTask(taskId))!.runs.find((r) => r.status === "running")!.herdrPane!;
}

const prompts = (w: World, pane: string) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "prompt" && c.args[2] === pane);

const LIMIT = "  ⎿  You've hit your Sonnet limit · resets 4pm (Asia/Tokyo)\n\n> \n  ? for shortcuts";

describe("runner: a pane stopped on a usage limit", () => {
  it("stops the run, puts the task back to Todo with the reason, and starts it again on the other model", async () => {
    const w = await world();
    const { tasks: [t], runner, alerts } = await started(w);
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.fakes.setTail("w9:p1", LIMIT);

    w.clock.advance(60_000);
    const report = await runner.tick();

    expect(report.stalled).toEqual([{ task: t!.identifier, reason: "limit" }]);
    const task = (await w.store.getTask(t!.id))!;
    expect(task.runs.map((r) => r.status)).toEqual(["ended", "running"]);
    const events = await w.store.listEvents(t!.id);
    const stop = events.find((e) => e.type === "stopped")!;
    expect(stop.actor).toEqual({ kind: "system", name: "runner" });
    expect(stop.body).toMatch(/上限/);
    expect(stop.body).toMatch(/sonnet/);
    expect(launchedModels(w)).toEqual(["sonnet", "opus"]);
    // The stopped run's tab is closed.
    expect(w.fakes.herdr().tabs.map((x) => x.tab_id)).not.toContain("w9:t1");
    expect(alerts.some((a) => /stalled: 1/.test(a) && a.includes(t!.identifier))).toBe(true);
  });

  it("frees the slot for the next task, and starts nothing on a model still on its limit", async () => {
    const w = await world();
    const { tasks: [a, b], runner } = await started(w, 2, { maxConcurrent: 1 });
    expect((await w.store.getTask(b!.id))!.state.name).toBe("Todo");
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.fakes.setTail("w9:p1", LIMIT);

    w.clock.advance(60_000);
    const first = await runner.tick();
    expect(first.stalled).toEqual([{ task: a!.identifier, reason: "limit" }]);
    expect(first.started).toHaveLength(1);
    expect(launchedModels(w)).toEqual(["sonnet", "opus"]);

    // The task now running hits the Opus limit too: neither task can start until a limit resets.
    const next = (await w.store.listTasks(w.org.id, { states: ["In Progress"] }))[0]!;
    const pane = await paneOf(w, next.id);
    w.fakes.setAgent(pane, "claude", "idle");
    w.fakes.setTail(pane, "You've hit your Opus limit · resets 4pm (Asia/Tokyo)");
    w.clock.advance(60_000);
    const second = await runner.tick();

    expect(second.stalled).toEqual([{ task: next.identifier, reason: "limit" }]);
    expect(second.started).toEqual([]);
    expect(second.skipped.map((s) => s.reason)).toEqual(["model_limit", "model_limit"]);
    for (const t of [a!, b!]) expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
  });

  it("uses the model again once its limit has reset", async () => {
    const w = await world();
    const { tasks: [t], runner } = await started(w);
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.fakes.setTail("w9:p1", LIMIT);
    w.clock.advance(60_000);
    await runner.tick();
    const p2 = await paneOf(w, t!.id);
    w.fakes.setAgent(p2, "claude", "idle");
    w.fakes.setTail(p2, "You've hit your Opus limit · resets 4pm (Asia/Tokyo)");
    w.clock.advance(60_000);
    await runner.tick();
    expect((await w.store.getTask(t!.id))!.state.name).toBe("Todo");

    w.clock.advance(24 * 3_600_000);
    const report = await runner.tick();
    expect(report.started.map((s) => s.task)).toEqual([t!.identifier]);
    expect(launchedModels(w).at(-1)).toBe("sonnet");
  });

  it("hands a stopped Claude task to Codex when both Claude models are limited", async () => {
    const w = await world();
    cursorGuard(w.home);
    const options = { agents: ["claude-code"], codexOnClaudeLimit: true, maxConcurrent: 1 };
    const { tasks: [t], runner } = await started(w, 1, options);
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.fakes.setTail("w9:p1", LIMIT);
    w.clock.advance(60_000);
    const { pane, sessionId, tab } = (await runner.tick()).started[0]!;
    const transcript = mkProject(w.home, ".claude/projects", "legal-app");
    const entry = (text: string, isApiErrorMessage = false) => JSON.stringify({
      type: "assistant", timestamp: w.clock.now.toISOString(), isApiErrorMessage,
      message: { content: [{ type: "text", text }] },
    });
    const progress = "The draft is in reply.md and still needs a final review.";
    const outage = "You've hit your Opus limit · resets 4pm (Asia/Tokyo)";
    writeFileSync(join(transcript, `${sessionId}.jsonl`), [entry(progress), entry(outage, true)].join("\n"));
    w.fakes.setAgent(pane, "claude", "idle");
    w.fakes.setTail(pane, outage);

    w.clock.advance(60_000);
    const report = await runner.tick();
    expect(report.started.map(({ task, agent }) => ({ task, agent }))).toEqual([{ task: t!.identifier, agent: "codex" }]);
    expect(w.fakes.herdr().tabs.map((t) => t.tab_id)).not.toContain(tab);
    const codex = w.fakes.calls("codex").at(-1)!;
    expect(codex.args.at(-1)).toContain(progress);
    expect(codex.env.SWARM_BOARD_RUN).toBe((await w.store.getTask(t!.id))!.lease!.runId);
    expect((await w.store.getTask(t!.id))!.delegate).toBe("claude-code");

    const queued = await w.todo();
    w.fakes.setAgent(report.started[0]!.pane, "codex", "idle");
    w.fakes.setTail(report.started[0]!.pane, "You've hit your usage limit. Try again later.");
    w.clock.advance(60_000);
    const limited = await runnerFor(w, options).tick();
    expect(limited.started.map((s) => s.agent)).toContain("grok");
    expect(limited.skipped.map((s) => s.reason)).not.toContain("model_limit");
    expect(limited.started.some((s) => s.task === queued.identifier && s.agent !== "grok")).toBe(false);

    w.clock.advance(24 * 3_600_000);
    expect((await runnerFor(w, options).tick()).started[0]?.agent).toBe("claude-code");
  });

  it("waits for Claude on confined tasks and preserves Claude as the preferred agent for new tasks", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const intake = await w.store.createTask(w.org.id, { title: "Intake", definition: DEF, project: "legal-app", state: "Todo" }, { kind: "system", name: "intake-gmail" });
    const regular = await w.todo();
    const until = new Date(w.clock.now.getTime() + 3_600_000);
    for (const model of ["sonnet", "opus"]) holdModel(join(w.fakes.root, "state"), model, until);

    const report = await runnerFor(w, { agents: ["claude-code"], codexOnClaudeLimit: true, sandbox: { intakeTasks: true } }).tick();

    expect(report.skipped).toContainEqual({ task: intake.identifier, reason: "model_limit" });
    expect(report.started.map(({ task, agent }) => ({ task, agent }))).toEqual([{ task: regular.identifier, agent: "codex" }]);
    expect((await w.store.getTask(regular.id))!.delegate).toBe("claude-code");
  });

  it("starts on Grok when Codex is limited too, then returns through Codex to Claude", async () => {
    const w = await world();
    cursorGuard(w.home);
    mkProject(w.home, "src", "legal-app");
    const stateDir = join(w.fakes.root, "state");
    const claudeUntil = new Date(w.clock.now.getTime() + 2 * 3_600_000);
    const codexUntil = new Date(w.clock.now.getTime() + 30 * 60_000);
    for (const model of ["sonnet", "opus"]) holdModel(stateDir, model, claudeUntil);
    holdModel(stateDir, "codex", codexUntil);
    const options = { agents: ["claude-code"], codexOnClaudeLimit: true, maxConcurrent: 1 };
    const runner = runnerFor(w, options);
    const task = await w.todo();

    const grok = await runner.tick();
    expect(grok.started.map(({ task: id, agent }) => ({ task: id, agent }))).toEqual([{ task: task.identifier, agent: "grok" }]);
    expect((await w.store.getTask(task.id))!.delegate).toBe("claude-code");
    w.fakes.setAgent(grok.started[0]!.pane, "grok", "working");

    w.clock.advance(31 * 60_000);
    const codex = await runner.tick();
    expect(codex.started.map(({ task: id, agent }) => ({ task: id, agent }))).toEqual([{ task: task.identifier, agent: "codex" }]);
    expect((await w.store.getTask(task.id))!.delegate).toBe("claude-code");
    const stopped = (await w.store.listEvents(task.id)).filter((e) => e.type === "stopped").at(-1);
    expect(stopped?.body).toContain("Codex");
    w.fakes.setAgent(codex.started[0]!.pane, "codex", "working");

    w.clock.advance(2 * 3_600_000);
    const claude = await runner.tick();
    expect(claude.started.map(({ task: id, agent }) => ({ task: id, agent }))).toEqual([{ task: task.identifier, agent: "claude-code" }]);
    expect((await w.store.listEvents(task.id)).filter((e) => e.type === "stopped").at(-1)?.body).toContain("Claude Code");
  });

  it("does not renew the lease of a pane on its limit", async () => {
    const w = await world();
    const { tasks: [t], runner } = await started(w);
    w.clock.advance(9 * 60_000);
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.fakes.setTail("w9:p1", LIMIT);
    await runner.tick();
    const renewed = (await w.store.listEvents(t!.id)).filter((e) => e.type === "lease_renewed");
    expect(renewed).toEqual([]);
  });
});

describe("runner: a pane idle without submitting or asking", () => {
  it("nudges it once after 20 minutes, then stops it after 20 more minutes without change", async () => {
    const w = await world();
    const { tasks: [t], runner, alerts } = await started(w);
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.fakes.setTail("w9:p1", "本人への返事を書きました。\n\n> ");
    w.clock.advance(60_000);
    await runner.tick(); // first seen idle

    for (let i = 0; i < 3; i++) {
      w.clock.advance(5 * 60_000);
      expect((await runner.tick()).stalled).toEqual([]);
    }
    expect(prompts(w, "w9:p1")).toHaveLength(0);
    w.clock.advance(6 * 60_000); // 21 minutes idle
    await runner.tick();
    const nudges = prompts(w, "w9:p1");
    expect(nudges).toHaveLength(1);
    expect(nudges[0]!.args[3]).toMatch(/sb submit/);
    expect(nudges[0]!.args[3]).toMatch(/sb ask/);

    for (let i = 0; i < 3; i++) {
      w.clock.advance(5 * 60_000);
      expect((await runner.tick()).stalled).toEqual([]);
    }
    w.clock.advance(6 * 60_000);
    const report = await runner.tick();
    expect(report.stalled).toEqual([{ task: t!.identifier, reason: "idle" }]);
    expect(prompts(w, "w9:p1")).toHaveLength(1);
    const task = (await w.store.getTask(t!.id))!;
    expect(task.runs[0]!.status).toBe("ended");
    const stop = (await w.store.listEvents(t!.id)).find((e) => e.type === "stopped")!;
    expect(stop.body).toMatch(/提出も ask もせず/);
    expect(alerts.some((a) => /stalled: 1/.test(a))).toBe(true);
  });

  it("starts counting again when the nudged agent goes back to work", async () => {
    const w = await world();
    const { runner } = await started(w);
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.clock.advance(60_000);
    await runner.tick();
    w.clock.advance(21 * 60_000);
    await runner.tick();
    expect(prompts(w, "w9:p1")).toHaveLength(1);

    w.fakes.setAgent("w9:p1", "claude", "working");
    w.clock.advance(10 * 60_000);
    await runner.tick();
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.clock.advance(60_000);
    expect((await runner.tick()).stalled).toEqual([]);
    w.clock.advance(15 * 60_000);
    expect((await runner.tick()).stalled).toEqual([]);
    w.clock.advance(6 * 60_000);
    expect((await runner.tick()).stalled).toHaveLength(1);
    expect(prompts(w, "w9:p1")).toHaveLength(1);
  });

  it("takes the idle time from the org's settings", async () => {
    const w = await world();
    const { runner } = await started(w, 1, { stalled: { idleMs: 5 * 60_000, afterNudgeMs: 5 * 60_000 } });
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.clock.advance(60_000);
    await runner.tick();
    w.clock.advance(6 * 60_000);
    await runner.tick();
    expect(prompts(w, "w9:p1")).toHaveLength(1);
    w.clock.advance(6 * 60_000);
    expect((await runner.tick()).stalled).toHaveLength(1);
  });
});

// 2026-12-06: on a new machine, Claude Code's folder-trust dialog held a pane. No hook sees that dialog, so nothing
// reached the Inbox, and the runner counted the pane as working.
describe("runner: a pane held by a dialog the board does not know", () => {
  // The screen can show what must not leave the pane (a login URL, a token in a command): the notice never quotes it.
  const SCREEN = " Paste code here if prompted > \n https://login.example.com/oauth?code=SECRET-123\n Enter to confirm · Esc to cancel";
  const told = async (w: World) => (await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "chief-of-staff" && m.body.includes("確認で止まって"));

  it("tells the person once in the Chief of Staff's conversation after 3 minutes, without the screen, and keeps the run", async () => {
    const w = await world();
    const { tasks: [t], runner } = await started(w);
    w.fakes.setAgent("w9:p1", "claude", "blocked");
    w.fakes.setTail("w9:p1", SCREEN);

    w.clock.advance(60_000);
    expect((await runner.tick()).blocked).toEqual([]);
    w.clock.advance(3 * 60_000);
    expect((await runner.tick()).blocked).toEqual([t!.identifier]);
    w.clock.advance(10 * 60_000);
    expect((await runner.tick()).blocked).toEqual([]);

    const said = await told(w);
    expect(said).toHaveLength(1);
    expect(said[0]!.refs).toEqual([t!.identifier]);
    expect(said[0]!.body).toContain(t!.identifier);
    expect(said[0]!.body).not.toContain("SECRET-123");
    expect(said[0]!.body).not.toContain("login.example.com");
    expect(prompts(w, "w9:p1")).toHaveLength(0);
    expect((await w.store.getTask(t!.id))!.lease).not.toBeNull();
  });

  it("says nothing while the dialog is a request the Inbox has too", async () => {
    const w = await world();
    const { tasks: [t], runner } = await started(w);
    await w.store.openAsk(t!.id, { agent: "claude-code", kind: "permission", payload: { tool_name: "Bash", tool_input: { command: "gh pr create" } } });
    w.fakes.setAgent("w9:p1", "claude", "blocked");

    for (let i = 0; i < 4; i++) {
      w.clock.advance(5 * 60_000);
      expect((await runner.tick()).blocked).toEqual([]);
    }
    expect(await told(w)).toHaveLength(0);
  });
});

describe("runner: panes it leaves alone", () => {
  it("does not stop or nudge a pane whose agent waits on the person's answer (Inbox)", async () => {
    const w = await world();
    const { tasks: [t], runner } = await started(w);
    await w.store.openAsk(t!.id, { agent: "claude-code", kind: "question", payload: { question: "どちらにしますか" } });
    w.fakes.setAgent("w9:p1", "claude", "idle");

    for (let i = 0; i < 12; i++) {
      w.clock.advance(5 * 60_000);
      const report = await runner.tick();
      expect(report.stalled).toEqual([]);
      expect(report.expired).toEqual([]);
    }
    expect(prompts(w, "w9:p1")).toHaveLength(0);
    expect((await w.store.getTask(t!.id))!.lease).not.toBeNull();
  });

  it("does not stop a working pane, and keeps its lease", async () => {
    const w = await world();
    const { tasks: [t], runner } = await started(w);
    w.fakes.setAgent("w9:p1", "claude", "working");
    // Text about limits in a working pane (e.g. the agent reading docs) is not a stop.
    w.fakes.setTail("w9:p1", "rate limit reached in the API docs example");

    for (let i = 0; i < 12; i++) {
      w.clock.advance(5 * 60_000);
      const report = await runner.tick();
      expect(report.stalled).toEqual([]);
      expect(report.expired).toEqual([]);
    }
    expect(prompts(w, "w9:p1")).toHaveLength(0);
    expect((await w.store.getTask(t!.id))!.lease).not.toBeNull();
  });
});
