// Tasks of a worktree project run in their own git worktree: real git on temporary repositories, fake herdr.
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { git, launchScripts, mkProject, mkRepo, world, type World } from "./support.ts";

function runnerFor(w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}, alerts: string[] = []) {
  return createRunner({
    store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`,
    now: () => w.clock.now, systemProject: "board", onAlert: (m) => alerts.push(m), ...extra,
  });
}

const cwdOf = (w: World) => w.fakes.herdr().tabs.at(-1)!.cwd!;

/** The agent submits and the person approves: the task is Done. */
async function finish(w: World, id: string) {
  const task = (await w.store.getTask(id))!;
  await w.store.submitForReview(id, task.lease!.agent, { note: "done" }, { runId: task.lease!.runId });
  await w.store.act(id, "go");
  expect((await w.store.getTask(id))!.state.name).toBe("Done");
}

describe("worktree tasks", () => {
  it("starts a task about swarm-board in a worktree on its own branch beside the checkout", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    const t = await w.todo({ project: "board", delegate: "claude-code" });

    await runnerFor(w).tick();

    const wt = `${repo}.wt/${t.identifier.toLowerCase()}`;
    expect(cwdOf(w)).toBe(wt);
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("wk/ex-1");
    expect(git(wt, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"));
    const prompt = launchScripts(w)[0]!;
    expect(prompt).toContain("wk/ex-1");
    expect(prompt).toContain("pnpm install");
    expect(prompt).not.toContain("Work in a git worktree on a branch of your own");
  });

  it("tells the agent of a swarm-board task to ask for permission and put the change into use itself", async () => {
    const w = await world();
    mkRepo(w, "board");
    await w.todo({ project: "board" });

    await runnerFor(w).tick();

    const prompt = launchScripts(w)[0]!;
    expect(prompt).toContain("Before you submit, ask");
    expect(prompt).not.toContain("say what has to be done to put it into use");
  });

  it("branches from main even when the checkout is on another branch", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    git(repo, "checkout", "-qb", "wip");
    git(repo, "commit", "-qm", "unfinished", "--allow-empty");
    await w.todo({ project: "board" });

    await runnerFor(w).tick();

    expect(git(cwdOf(w), "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"));
  });

  it("reuses the worktree when the task starts again, with what the earlier run left in it", async () => {
    const w = await world();
    mkRepo(w, "board");
    const t = await w.todo({ project: "board", delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();
    const wt = cwdOf(w);
    writeFileSync(join(wt, "half-done.txt"), "x");
    const task = (await w.store.getTask(t.id))!;
    await w.store.releaseLease(t.id, "claude-code", "launch_failed", { runId: task.lease!.runId });

    expect((await runner.tick()).started).toHaveLength(1);

    expect(cwdOf(w)).toBe(wt);
    expect(existsSync(join(wt, "half-done.txt"))).toBe(true);
  });

  it("makes the worktree again after its folder was deleted by hand", async () => {
    const w = await world();
    mkRepo(w, "board");
    const t = await w.todo({ project: "board", delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();
    const wt = cwdOf(w);
    const task = (await w.store.getTask(t.id))!;
    await w.store.releaseLease(t.id, "claude-code", "launch_failed", { runId: task.lease!.runId });
    rmSync(wt, { recursive: true });

    expect((await runner.tick()).started).toHaveLength(1);

    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("wk/ex-1");
  });

  it("puts the worktree back on the task's branch when its folder was removed", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    git(repo, "branch", "wk/ex-1", "main");
    await w.todo({ project: "board" });

    expect((await runnerFor(w).tick()).started).toHaveLength(1);

    expect(git(cwdOf(w), "rev-parse", "--abbrev-ref", "HEAD")).toBe("wk/ex-1");
  });

  it("leaves other projects in their checkout, unless tools.json says worktree", async () => {
    const w = await world();
    const app = mkRepo(w, "legal-app");
    const web = mkRepo(w, "web-app");
    await w.todo();
    await w.todo({ project: "web-app" });

    await runnerFor(w, { projects: { "web-app": { worktree: true } } }).tick();

    const cwds = w.fakes.herdr().tabs.map((t) => t.cwd);
    expect(cwds).toContain(app);
    expect(cwds).toContain(`${web}.wt/ex-2`);
  });

  it("asks an agent left in the checkout to judge whether to make its own worktree", async () => {
    const w = await world();
    mkRepo(w, "legal-app");
    await w.todo();

    await runnerFor(w).tick();

    expect(launchScripts(w)[0]!).toContain("judge whether to work in a git worktree of your own");
  });

  it("does not ask that of an agent the runner already put in a worktree", async () => {
    const w = await world();
    mkRepo(w, "board");
    await w.todo({ project: "board" });

    await runnerFor(w).tick();

    expect(launchScripts(w)[0]!).not.toContain("judge whether to work in a git worktree of your own");
  });

  it("lets tools.json turn the worktree off for swarm-board's own project", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    await w.todo({ project: "board" });

    await runnerFor(w, { projects: { board: { worktree: false } } }).tick();

    expect(cwdOf(w)).toBe(repo);
  });

  it("does not start the agent in the checkout when the worktree cannot be made", async () => {
    const w = await world();
    mkProject(w.home, "src", "board");
    const t = await w.todo({ project: "board" });
    const alerts: string[] = [];

    const report = await runnerFor(w, {}, alerts).tick();

    expect(report.skipped).toEqual([{ task: t.identifier, reason: "launch_failed" }]);
    expect(w.fakes.herdr().tabs).toEqual([]);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
    expect(alerts.join("\n")).toContain("could not start");
  });

  it("does not take a folder that is not a worktree of the project", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    mkProject(w.home, "src/board.wt", "ex-1");
    await w.todo({ project: "board" });

    expect((await runnerFor(w).tick()).started).toEqual([]);
    expect(existsSync(`${repo}.wt/ex-1`)).toBe(true);
  });

  it("runs no hook of the repository while making the worktree", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    const mark = join(w.fakes.root, "hook-ran");
    writeFileSync(join(repo, ".git/hooks/post-checkout"), `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    await w.todo({ project: "board" });

    await runnerFor(w).tick();

    expect(existsSync(mark)).toBe(false);
  });

  it("removes the worktree of a Done task that has no changes left, and keeps the branch", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    const t = await w.todo({ project: "board" });
    const runner = runnerFor(w);
    await runner.tick();
    const wt = cwdOf(w);
    git(wt, "commit", "-qm", "work", "--allow-empty");
    mkProject(wt, "node_modules", "installed");
    await finish(w, t.id);

    await runner.tick();

    expect(existsSync(wt)).toBe(false);
    expect(git(repo, "log", "-1", "--format=%s", "wk/ex-1")).toBe("work");
  });

  it("keeps a Done task's worktree while changes are left in it, and removes it once they are gone", async () => {
    const w = await world();
    mkRepo(w, "board");
    const t = await w.todo({ project: "board" });
    const alerts: string[] = [];
    const runner = runnerFor(w, {}, alerts);
    await runner.tick();
    const wt = cwdOf(w);
    writeFileSync(join(wt, "not-committed.txt"), "x");
    await finish(w, t.id);

    await runner.tick();
    expect(existsSync(join(wt, "not-committed.txt"))).toBe(true);

    rmSync(join(wt, "not-committed.txt"));
    await runner.tick();
    expect(existsSync(wt)).toBe(false);
    expect(alerts).toEqual([]);
  });

  it("keeps the worktree while the task is not Done, and never removes one it did not make", async () => {
    const w = await world();
    const repo = mkRepo(w, "board");
    const t = await w.todo({ project: "board" });
    git(repo, "worktree", "add", "-q", "-b", "mine", `${repo}.wt/mine`, "main");
    const runner = runnerFor(w);
    await runner.tick();
    const wt = cwdOf(w);
    const task = (await w.store.getTask(t.id))!;
    await w.store.submitForReview(t.id, task.lease!.agent, { note: "done" }, { runId: task.lease!.runId });

    await runner.tick();

    expect(existsSync(wt)).toBe(true);
    expect(existsSync(realpathSync(`${repo}.wt/mine`))).toBe(true);
  });
});
