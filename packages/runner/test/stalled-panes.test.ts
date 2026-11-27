// 2026-11-27: four In Progress panes had stopped working (three on a usage limit, one idle without submitting),
// yet their leases kept being renewed and the 4 slots stayed full for a day.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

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
  return w.fakes
    .calls("herdr")
    .filter((c) => c.args[0] === "pane" && c.args[1] === "run" && /^sh '/.test(c.args[3] ?? ""))
    .map((c) => /--model '?([a-z]+)/.exec(readFileSync(/^sh '([^']+)'$/.exec(c.args[3]!)![1]!, "utf8"))?.[1] ?? "none");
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
