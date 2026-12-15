import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { holdModel } from "../src/model-limits.ts";
import { launchScripts, mkProject, world, type World } from "./support.ts";

const runnerFor = (w: World) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

function hooksFile(w: World, entry: Record<string, unknown>) {
  const path = join(w.home, ".cursor", "hooks.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ version: 1, hooks: { preToolUse: [entry] } }));
}
const GUARD = { command: "exec node /x/packages/guard/bin/sb-guard.ts cursor", failClosed: true };

describe("runner: the Cursor executors", () => {
  it.each([
    ["cursor-carbon", "gemini-4-carbon-high"],
    ["cursor-neon", "gemini-4-neon-high"],
  ])("%s starts cursor-agent on %s", async (delegate, model) => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    hooksFile(w, GUARD);
    await w.todo({ delegate });
    await runnerFor(w).tick();
    expect(launchScripts(w).at(-1)).toContain(`env -u ANTHROPIC_API_KEY -u CURSOR_API_KEY cursor-agent --model ${model} -- `);
    expect(launchScripts(w).at(-1)).not.toMatch(/--force|--yolo/);
  });

  it.each([
    ["no hooks file", null],
    ["a guard that fails open", { ...GUARD, failClosed: false }],
    ["another hook only", { command: "true", failClosed: true }],
  ])("does not start one with %s", async (_, entry) => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    if (entry) hooksFile(w, entry);
    const t = await w.todo({ delegate: "cursor-carbon" });
    const report = await runnerFor(w).tick();
    expect(report.started).toEqual([]);
    expect(report.skipped).toContainEqual({ task: t.identifier, reason: "launch_failed" });
    expect((await w.store.getTask(t.id))!.lease).toBeFalsy();
  });
});

describe("runner: Grok standing in for Claude Code", () => {
  it.each([
    ["without the guard hook, waits", false, []],
    ["with it, hands the task over", true, ["grok"]],
  ])("%s", async (_, installed, started) => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    if (installed) hooksFile(w, GUARD);
    const stateDir = `${w.fakes.root}/state`;
    const until = new Date(w.clock.now.getTime() + 3_600_000);
    for (const model of ["sonnet", "opus", "codex"]) holdModel(stateDir, model, until);
    await w.todo({ delegate: "claude-code" });
    const runner = createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir, now: () => w.clock.now, codexOnClaudeLimit: true });
    const report = await runner.tick();
    expect(report.started.map((s) => s.agent)).toEqual(started);
    expect(report.skipped.map((s) => s.reason)).not.toContain("launch_failed");
  });
});

describe("runner: the default order without the guard hook", () => {
  const runner = (w: World, agents?: string[]) =>
    createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, ...(agents ? { agents } : {}) });

  it("leaves out the executors that need it, and keeps their name off the tasks", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const tasks = [await w.todo(), await w.todo(), await w.todo()];
    const report = await runner(w).tick();
    expect(report.started.map((s) => s.agent)).toEqual(["claude-code", "codex", "claude-code"]);
    expect(report.skipped).toEqual([]);
    for (const t of tasks) expect((await w.store.getTask(t.id))!.delegate).not.toBe("grok");
  });

  it("leaves the task unclaimed when no other executor is there", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo();
    const report = await runner(w, ["grok"]).tick();
    expect(report.skipped).toEqual([{ task: t.identifier, reason: "launch_failed" }]);
    expect((await w.store.getTask(t.id))!.delegate).toBeFalsy();
  });
});
