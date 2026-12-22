import { readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addTaskFile, readRunVars } from "@swarm-board/cli";
import { createRunner } from "../src/index.ts";
import { byUrgency } from "../src/runner.ts";
import type { Task } from "@swarm-board/core";
import { cursorGuard, mkProject, world, type World } from "./support.ts";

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

/** The pane runs `sh '<file>'`; the agent's command line is in that file. */
function launchScript(paneCommand: string): string {
  const m = /^sh '([^']+)'$/.exec(paneCommand);
  expect(m, paneCommand).not.toBeNull();
  return readFileSync(m![1]!, "utf8");
}

describe("runner: the start line", () => {
  it("puts put-off tasks last, in the order they were put off, whatever their priority; 今すぐ still goes first", () => {
    const task = (title: string, priority: number, putOffAt: string | null, labels: string[] = []) =>
      ({ title, priority, putOffAt, labels, stateChangedAt: "2026-11-01T00:00:00.000Z" }) as unknown as Task;
    const line = byUrgency([
      task("second", 1, "2026-11-02T00:00:00.000Z"),
      task("low", 4, null),
      task("first", 3, "2026-11-01T00:00:00.000Z"),
      task("now", 3, "2026-11-03T00:00:00.000Z", ["今すぐ"]),
      task("high", 2, null),
    ]);
    expect(line.map((t) => t.title)).toEqual(["now", "high", "low", "first", "second"]);
  });
});

describe("runner: starting Todo tasks", () => {
  it("claims a Todo task, opens a tab named after it in the project's workspace and records the place on the run", async () => {
    const w = await world();
    const dir = mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });

    const report = await runnerFor(w).tick();

    expect(report.started).toEqual([
      expect.objectContaining({ task: t.identifier, agent: "claude-code", workspace: "w9", tab: "w9:t1", pane: "w9:p1" }),
    ]);
    const task = (await w.store.getTask(t.id))!;
    expect(task.state.name).toBe("In Progress");
    expect(task.lease?.agent).toBe("claude-code");
    expect(task.runs[0]).toMatchObject({ herdrWorkspace: "w9", herdrPane: "w9:p1", status: "running" });
    expect(task.runs[0]!.sessionId).toMatch(/^[0-9a-f-]{36}$/);

    expect(w.fakes.herdr().workspaces).toEqual([{ workspace_id: "w9", label: "swarm-board" }]);
    expect(w.fakes.herdr().tabs).toEqual([
      expect.objectContaining({
        tab_id: "w9:t1",
        label: t.identifier,
        cwd: dir,
        env: expect.objectContaining({ SWARM_BOARD_TASK: t.id, SWARM_BOARD_RUN: task.runs[0]!.id, SWARM_BOARD_DB: w.dbPath }),
      }),
    ]);
    const run = w.fakes.calls("herdr").find((c) => c.args[0] === "pane" && c.args[1] === "run")!;
    expect(run.args.slice(0, 3)).toEqual(["pane", "run", "w9:p1"]);
    expect(run.args.slice(3).join(" ").length).toBeLessThan(400); // a long line typed into a pane gets cut
    const command = launchScript(run.args.slice(3).join(" "));
    expect(command).toContain("claude");
    expect(command).toContain(`--session-id ${task.runs[0]!.sessionId}`);
    expect(command).toContain(t.identifier);
  });

  it("starts Claude Code in the person's own permission mode, with the guard (Claude Code dialect) in front of every tool", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code" });

    await runnerFor(w).tick();

    const run = w.fakes.calls("herdr").find((c) => c.args[0] === "pane" && c.args[1] === "run")!;
    const command = launchScript(run.args.slice(3).join(" "));
    // Asking for bypassPermissions while the person's settings disable it drops the pane to the stricter default mode.
    expect(command).not.toContain("--permission-mode");
    const settingsPath = /--settings '?([^' ]+)/.exec(command)![1]!;
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    expect(settings.hooks.PreToolUse[0]).toMatchObject({ matcher: "*" });
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toMatch(/sb-guard\.ts'? claude$/);
  });

  it("keeps every task of every project in one swarm-board workspace, one tab per task, with the Chief of Staff's tab", async () => {
    const w = await world();
    cursorGuard(w.home);
    mkProject(w.home, "src", "legal-app");
    mkProject(w.home, "src", "web-app");
    const a = await w.todo();
    const b = await w.todo();
    const c = await w.todo({ project: "web-app" });
    const runner = runnerFor(w, { chiefOfStaffTab: true });

    await runner.tick();
    const d = await w.todo();
    await runner.tick();

    const { workspaces, tabs } = w.fakes.herdr();
    expect(workspaces.map((x) => x.label)).toEqual(["swarm-board"]);
    expect(tabs.map((x) => x.label)).toEqual([a.identifier, "Chief of Staff", b.identifier, c.identifier, d.identifier]);
    const chiefOfStaffPane = w.fakes.calls("herdr").find((x) => x.args[0] === "pane" && x.args[1] === "run" && x.args.join(" ").includes("chief-of-staff"));
    expect(chiefOfStaffPane).toBeTruthy();
    const runs = await Promise.all([a, b, c, d].map(async (x) => (await w.store.getTask(x.id))!.runs[0]!.herdrPane));
    expect(new Set(runs).size).toBe(4);
  });

  it("reuses the swarm-board workspace that is already open, and never a workspace the human named", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    w.fakes.seedHerdr({
      workspaces: [
        { workspace_id: "w2P", label: "legal-app" },
        { workspace_id: "w3", label: "swarm-board" },
      ],
      tabs: [
        { tab_id: "w2P:t1", workspace_id: "w2P", label: "mine" },
        { tab_id: "w3:t1", workspace_id: "w3", label: "EX-1" },
      ],
    });
    const t = await w.todo();

    const report = await runnerFor(w).tick();

    expect(report.started[0]).toMatchObject({ workspace: "w3", tab: "w3:t2", pane: "w3:p2" });
    expect(w.fakes.herdr().workspaces).toHaveLength(2);
    expect(w.fakes.herdr().tabs.find((x) => x.tab_id === "w3:t2")!.label).toBe(t.identifier);
  });

  it("starts in <root>/<project> and skips tasks with no directory", async () => {
    const w = await world();
    const dir = mkProject(w.home, "src", "legal-app");
    const here = await w.todo();
    const nowhere = await w.todo({ project: "no-such-repo" });

    const report = await runnerFor(w).tick();

    expect(report.started.map((s) => s.task)).toEqual([here.identifier]);
    expect(report.skipped).toEqual([{ task: nowhere.identifier, reason: "no_project_dir" }]);
    expect(w.fakes.herdr().tabs[0]!.cwd).toBe(dir);
    expect((await w.store.getTask(nowhere.id))!.state.name).toBe("Todo");
  });

  it("refuses project names that would leave the project roots", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const escape = await w.todo({ project: "../src/legal-app" });
    const report = await runnerFor(w).tick();
    expect(report.skipped).toEqual([{ task: escape.identifier, reason: "no_project_dir" }]);
    expect(w.fakes.calls("herdr")).toEqual([]);
  });

  it("tells the agent to absorb the comment the person put on their go, and to rewrite the definition itself instead of asking", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ state: "Triage" });
    await w.store.move(t.id, "Todo", { comment: "そもそもどうするのが最適か考えるところから" });

    await runnerFor(w).tick();

    const run = w.fakes.calls("herdr").find((c) => c.args[0] === "pane" && c.args[1] === "run")!;
    const command = launchScript(run.args.slice(3).join(" "));
    expect(command).toContain("approved this task with a comment");
    expect(command).toContain("そもそもどうするのが最適か考えるところから");
    expect(command).toContain(`sb tasks redefine ${t.identifier}`);
  });

  it("assigns tasks without a delegate in the default order, least busy first", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await w.todo();
    await w.todo();
    cursorGuard(w.home);

    const report = await runnerFor(w).tick();

    expect(report.started.map((s) => s.agent)).toEqual(["claude-code", "codex", "grok"]);
    const commands = w.fakes.calls("herdr").filter((c) => c.args[1] === "run").map((c) => launchScript(c.args[3]!));
    expect(commands[1]).toMatch(/\bcodex\b/);
    expect(commands[2]).toContain("cursor-agent --model grok-4.7-high -- ");
  });

  it("keeps tasks in Todo beyond the concurrency limit", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const a = await w.todo();
    const b = await w.todo();

    const report = await runnerFor(w, { maxConcurrent: 1 }).tick();

    expect(report.started.map((s) => s.task)).toEqual([a.identifier]);
    expect(report.skipped).toEqual([{ task: b.identifier, reason: "capacity" }]);
  });

  it("does not count an agent that only waits for the person's answer against the limit", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const asking = await w.todo();
    const runner = runnerFor(w, { maxConcurrent: 1 });
    await runner.tick();
    await w.store.openAsk(asking.id, { agent: "claude-code", kind: "question", payload: { question: "どっち?" } });
    const next = await w.todo();

    const report = await runner.tick();

    expect(report.started.map((s) => s.task)).toEqual([next.identifier]);
  });

  it("starts by priority, then what the person touched last", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const stale = await w.todo({ priority: 2 });
    await w.store.claimTask(stale.id, { agent: "claude-code" });
    await w.store.submitForReview(stale.id, "claude-code", { output: { body: "draft" } });
    await w.store.act(stale.id, "reject", { comment: "対象が違う" }); // sent back days ago, no lease
    w.clock.advance(3 * 86_400_000);
    const low = await w.todo({ priority: 4 });
    const fresh = await w.todo({ priority: 2 });
    const urgent = await w.todo({ priority: 1 });

    const report = await runnerFor(w, { maxConcurrent: 3 }).tick();

    expect(report.started.map((s) => s.task)).toEqual([urgent.identifier, fresh.identifier, stale.identifier]);
    expect(report.skipped).toEqual([{ task: low.identifier, reason: "capacity" }]);
  });

  it("leaves a task whose delegate runs on another machine in Todo, without an alert", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const there = await w.todo({ delegate: "claude-code-mac" });
    const here = await w.todo({ delegate: "claude-code" });
    const alerts: string[] = [];

    const report = await runnerFor(w, { elsewhere: ["claude-code-mac"], onAlert: (m) => alerts.push(m) }).tick();

    expect(report.started.map((s) => s.task)).toEqual([here.identifier]);
    expect(report.skipped).toEqual([{ task: there.identifier, reason: "elsewhere" }]);
    expect((await w.store.getTask(there.id))!.state.name).toBe("Todo");
    expect(alerts).toEqual([]);
  });

  it("gives the task back to Todo and alerts when herdr fails to start it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo();
    w.fakes.reply("herdr", "workspace list", { exitCode: 1 });
    const alerts: string[] = [];

    const report = await runnerFor(w, { onAlert: (m) => alerts.push(m) }).tick();

    expect(report.skipped).toEqual([{ task: t.identifier, reason: "launch_failed" }]);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
    expect(alerts[0]).toContain(t.identifier);
  });
});

describe("runner: a launch that fails after the tab opened", () => {
  it("closes the tab it opened, so a retry does not pile up tabs", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo();
    w.fakes.reply("herdr", "pane run", { exitCode: 1 });

    const report = await runnerFor(w, { onAlert: () => undefined }).tick();

    expect(report.skipped).toEqual([{ task: t.identifier, reason: "launch_failed" }]);
    expect(w.fakes.herdr().tabs).toEqual([]);
  });
});

describe("runner: subscription only", () => {
  it("starts nothing and alerts when ANTHROPIC_API_KEY is in the environment", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo();
    const alerts: string[] = [];

    const report = await runnerFor(w, {
      env: { ...w.fakes.env, ANTHROPIC_API_KEY: "sk-ant-test" },
      onAlert: (m) => alerts.push(m),
    }).tick();

    expect(report.stopped).toBe("anthropic_api_key");
    expect(report.started).toEqual([]);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
    expect(w.fakes.calls()).toEqual([]);
    expect(alerts[0]).toContain("ANTHROPIC_API_KEY");
  });

  it("strips a key the pane might inherit from the herdr server", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await w.todo();
    await runnerFor(w, { agents: ["claude-code", "codex"] }).tick();
    for (const c of w.fakes.calls("herdr").filter((c) => c.args[1] === "run")) {
      expect(launchScript(c.args[3]!)).toMatch(/^env -u ANTHROPIC_API_KEY /);
    }
  });
});

describe("runner: restarting the same task again and again", () => {
  it("puts a task on hold with one comment once its runs ended 3 times within an hour, instead of opening another tab", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();
    for (let i = 0; i < 2; i++) {
      w.clock.advance(11 * 60_000);
      expect((await runner.tick()).started.map((s) => s.task)).toEqual([t.identifier]);
    }
    w.clock.advance(11 * 60_000);
    const report = await runner.tick();
    expect(report.started).toEqual([]);
    const task = (await w.store.getTask(t.id))!;
    expect(task.state.name).toBe("Backlog");
    expect((await w.store.listEvents(t.id)).filter((e) => e.body.includes("起動し直し")).length).toBe(1);
    w.clock.advance(11 * 60_000);
    expect((await runner.tick()).started).toEqual([]);
  });
});

describe("runner: heartbeat", () => {
  it("returns a task whose lease was not renewed to Todo after the lease expires, then starts it again", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();

    w.clock.advance(9 * 60_000);
    expect((await runner.tick()).expired).toEqual([]);

    w.clock.advance(2 * 60_000);
    const report = await runner.tick();
    expect(report.expired).toEqual([t.identifier]);
    const task = (await w.store.getTask(t.id))!;
    expect(task.runs.map((r) => r.status).sort()).toEqual(["expired", "running"]);
    expect(report.started.map((s) => s.task)).toEqual([t.identifier]);
  });

  // EX-122: the agent kept working in its pane without `sb heartbeat`, and its run was expired under it.
  it.each(["working", "blocked", "idle", "done"] as const)("keeps the lease of an agent still %s in its pane, though it does not renew", async (status) => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();
    w.fakes.setAgent("w9:p1", "claude", status);

    for (let i = 0; i < 4; i++) {
      w.clock.advance(5 * 60_000);
      const report = await runner.tick();
      expect(report.expired).toEqual([]);
      expect(report.started).toEqual([]);
    }
    const task = (await w.store.getTask(t.id))!;
    expect(task.lease).not.toBeNull();
    expect(task.runs.map((r) => r.status)).toEqual(["running"]);
  });

  it("keeps the lease of a live agent even when the runner was away past the expiry", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();
    w.fakes.setAgent("w9:p1", "claude", "working");

    w.clock.advance(30 * 60_000);
    expect((await runner.tick()).expired).toEqual([]);
    expect((await w.store.getTask(t.id))!.lease).not.toBeNull();
  });

  it("expires the lease when the agent's pane is gone or no agent is left in it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const gone = await w.todo({ delegate: "claude-code" });
    const quit = await w.todo({ delegate: "claude-code" });
    const runner = runnerFor(w);
    await runner.tick();
    w.fakes.setAgent("w9:p1", "claude", "working");
    w.fakes.closePane("w9:p1");
    w.fakes.setAgent("w9:p2", null);

    w.clock.advance(11 * 60_000);
    expect((await runner.tick()).expired.sort()).toEqual([gone.identifier, quit.identifier].sort());
  });

  it("keeps a task whose agent renews its lease", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "codex" });
    const runner = runnerFor(w);
    await runner.tick();

    for (let i = 0; i < 3; i++) {
      w.clock.advance(8 * 60_000);
      await w.store.renewLease(t.id, "codex");
      expect((await runner.tick()).expired).toEqual([]);
    }
    expect((await w.store.getTask(t.id))!.runs).toHaveLength(1);
  });
});

describe("runner: closing the tabs it opened", () => {
  async function startedIn(w: World) {
    mkProject(w.home, "src", "legal-app");
    const runner = runnerFor(w);
    const t = await w.todo({ delegate: "claude-code" });
    await runner.tick();
    // The human opens their own tab in the same workspace.
    w.fakes.seedHerdr({ workspaces: [], tabs: [{ tab_id: "w9:t7", workspace_id: "w9", label: "notes" }] });
    return { runner, t };
  }
  const tabLabels = (w: World) => w.fakes.herdr().tabs.map((x) => x.label);
  const submit = (w: World, id: string) => w.store.submitForReview(id, "claude-code", { output: { body: "draft" } });

  it("closes the task's tab once the agent submitted it, and leaves the human's tabs alone", async () => {
    const w = await world();
    const { runner, t } = await startedIn(w);

    await submit(w, t.id);
    expect((await runner.tick()).closed).toEqual(["w9:t1"]);
    expect(tabLabels(w)).toEqual(["notes"]);

    await w.store.act(t.id, "go");
    expect((await w.store.getTask(t.id))!.state.type).toBe("completed");
    expect((await runner.tick()).closed).toEqual([]);
    expect(tabLabels(w)).toEqual(["notes"]);
  });

  it("closes the tab of a Canceled task", async () => {
    const w = await world();
    const { runner, t } = await startedIn(w);
    await submit(w, t.id);
    await w.store.act(t.id, "archive");
    expect((await w.store.getTask(t.id))!.state.type).toBe("canceled");

    expect((await runner.tick()).closed).toEqual(["w9:t1"]);
    expect(tabLabels(w)).toEqual(["notes"]);
  });

  it("closes the tab of a run the human stopped, and starts the task again in a new tab", async () => {
    const w = await world();
    const { runner, t } = await startedIn(w);
    await w.store.stop(t.id, { comment: "wrong direction" });

    const report = await runner.tick();

    expect(report.closed).toEqual(["w9:t1"]);
    expect(report.started).toEqual([expect.objectContaining({ task: t.identifier, tab: "w9:t8" })]);
    expect(tabLabels(w)).toEqual(["notes", t.identifier]);
  });

  it("closes the previous run's tab before it starts the task again after feedback", async () => {
    const w = await world();
    const { runner, t } = await startedIn(w);
    await submit(w, t.id);
    await w.store.act(t.id, "go", { comment: "make it shorter" });

    const report = await runner.tick();

    expect(report.started).toEqual([expect.objectContaining({ task: t.identifier, tab: "w9:t8" })]);
    expect(w.fakes.herdr().tabs.map((x) => x.tab_id)).toEqual(["w9:t7", "w9:t8"]);
  });

  it("starts the task again even when the human already closed the previous tab", async () => {
    const w = await world();
    const { t } = await startedIn(w);
    await submit(w, t.id);
    await w.store.act(t.id, "go", { comment: "make it shorter" });
    // The human closes it in herdr first.
    execFileSync(`${w.fakes.binDir}/herdr`, ["tab", "close", "w9:t1"], { env: w.fakes.env });
    const alerts: string[] = [];

    const report = await runnerFor(w, { onAlert: (m) => alerts.push(m) }).tick();

    expect(report.started).toEqual([expect.objectContaining({ task: t.identifier })]);
    expect(alerts).toEqual([]);
  });

  it("never closes a tab it did not open, even one named like a task", async () => {
    const w = await world();
    const { runner, t } = await startedIn(w);
    w.fakes.seedHerdr({ workspaces: [], tabs: [{ tab_id: "w9:t9", workspace_id: "w9", label: t.identifier }] });
    await submit(w, t.id);
    await w.store.act(t.id, "go");

    await runner.tick();

    expect(w.fakes.herdr().tabs.map((x) => x.tab_id)).toEqual(["w9:t7", "w9:t9"]);
  });
});

describe("runner: what the agent's shell commands see", () => {
  it("hands Codex the task's variables and the PATH with sb through its own shell policy", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "codex" });

    await runnerFor(w).tick();

    const codex = w.fakes.calls("codex");
    expect(codex).toHaveLength(1);
    const run = (await w.store.getTask(t.id))!.runs[0]!;
    const shell = codex[0]!.shellEnv!;
    expect(shell).toMatchObject({
      SWARM_BOARD_ORG: "EX",
      SWARM_BOARD_TASK: t.id,
      SWARM_BOARD_RUN: run.id,
      SWARM_BOARD_AGENT: "codex",
      SWARM_BOARD_DB: w.dbPath,
      SWARM_BOARD_STATE_DIR: `${w.fakes.root}/state`,
    });
    expect(shell.PATH!.split(":")[0]).toBe(`${w.fakes.root}/state/bin`);
    expect(shell.PATH).toContain(w.fakes.binDir);
  });
});

describe("runner: a database URL (it holds a password) is never a command argument", () => {
  const URL_WITH_PASSWORD = "postgres://sb:not-a-real-password@db.example.com/board";

  it.each(["SWARM_BOARD_DATABASE_URL", "SWARM_BOARD_DB"] as const)("reaches the agents' and the Chief of Staff's environment from %s, and no argv or kept file", async (name) => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "codex" });
    await w.todo({ delegate: "claude-code", title: "second" });

    await runnerFor(w, { env: { ...w.fakes.env, [name]: URL_WITH_PASSWORD }, chiefOfStaffTab: true }).tick();

    const calls = [...w.fakes.calls("herdr"), ...w.fakes.calls("codex"), ...w.fakes.calls("claude")];
    for (const c of calls) expect(c.args.join(" ")).not.toContain("not-a-real-password");
    const agents = [...w.fakes.calls("codex"), ...w.fakes.calls("claude")];
    expect(agents).toHaveLength(3);
    for (const c of agents) expect(c.env[name]).toBe(URL_WITH_PASSWORD);
    const state = `${w.fakes.root}/state`;
    for (const f of readdirSync(state, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())) {
      expect(readFileSync(join(f.parentPath, f.name), "utf8")).not.toContain("not-a-real-password");
    }
  });

  it("leaves no file with the password when the pane could not be told to read it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    w.fakes.reply("herdr", "pane run", { exitCode: 1 });

    await runnerFor(w, { env: { ...w.fakes.env, SWARM_BOARD_DATABASE_URL: URL_WITH_PASSWORD } }).tick();

    expect(readdirSync(`${w.fakes.root}/state/launch`).filter((f) => f.endsWith(".vars.sh"))).toEqual([]);
  });
});

describe("runner: starting again after the human's feedback", () => {
  const lastCommand = (w: World) => {
    const runs = w.fakes.calls("herdr").filter((c) => c.args[0] === "pane" && c.args[1] === "run");
    return launchScript(runs.at(-1)!.args.slice(3).join(" "));
  };
  /** The feedback section: before the list of all the task's comments. */
  const feedbackPart = (prompt: string) => prompt.split("Comments on this task so far")[0]!;

  it("puts the feedback, comments and rejection reasons since the last submission in the first prompt, verbatim", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "codex" });
    const runner = runnerFor(w);
    await runner.tick();
    await w.store.comment(t.id, "old note before the draft");
    await w.store.submitForReview(t.id, "codex", { output: { body: "v1" } });
    await w.store.comment(t.id, "cite the 11/12 thread");
    await w.store.act(t.id, "go", { comment: "make it shorter" });

    await runner.tick();

    const first = feedbackPart(lastCommand(w));
    expect(first).toContain("cite the 11/12 thread");
    expect(first).toContain("make it shorter");
    expect(first).not.toContain("old note before the draft"); // still in the task's comments, listed after the feedback

    await w.store.submitForReview(t.id, "codex", { output: { body: "v2" } });
    await w.store.act(t.id, "reject", { comment: "wrong tone, it's legal's call" });
    await runner.tick();

    const second = feedbackPart(lastCommand(w));
    expect(second).toContain("wrong tone, it'\\''s legal'\\''s call");
    expect(second).not.toContain("make it shorter");
  });

  it("gives no feedback section on the first start", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "context the task already has");
    await runnerFor(w).tick();
    expect(lastCommand(w)).not.toMatch(/feedback/i);
  });
});

describe("runner: the first prompt", () => {
  const firstCommand = (w: World) => {
    const run = w.fakes.calls("herdr").find((c) => c.args[0] === "pane" && c.args[1] === "run")!;
    return launchScript(run.args.slice(3).join(" "));
  };

  it("does not list the decision rules, and tells the agent to search them at each judgement call", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.store.addHandoff(w.org.id, { project: "legal-app", text: "When adding people, add the group" });
    const t = await w.todo({ delegate: "claude-code" });
    await runnerFor(w).tick();
    const prompt = firstCommand(w);
    expect(prompt).not.toContain("When adding people, add the group");
    expect(prompt).toContain("sb rules search");
    expect(prompt).toContain("--project legal-app");
    expect(prompt).toContain("sb ask");
    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
  });

  it("lists the files the human attached to the task, with where they are on disk", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const kept = addTaskFile(`${w.fakes.root}/state`, t.id, "売上.xlsx", new TextEncoder().encode("x"));

    await runnerFor(w).tick();

    const prompt = firstCommand(w);
    expect(prompt).toContain("The human attached these files to the task");
    expect(prompt).toContain(`売上.xlsx: ${w.fakes.root}/state/files/${t.id}/${kept.name}`);
  });

  it("records what the pane was given, for a helper the agent starts beside itself", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });

    await runnerFor(w).tick();

    const run = (await w.store.getTask(t.id))!.runs[0]!;
    const record = readRunVars(`${w.fakes.root}/state`, run.id)!;
    expect(record.open).toMatchObject({ SWARM_BOARD_TASK: t.id, SWARM_BOARD_RUN: run.id, SWARM_BOARD_AGENT: "claude-code", SWARM_BOARD_DB: w.dbPath });
  });

  it("says nothing of files when none is attached", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code" });

    await runnerFor(w).tick();

    expect(firstCommand(w)).not.toContain("attached these files");
  });

  it("tells the agent of the weekly decisions task how to write to gbrain decisions/", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code", labels: ["decisions-proposal"] });
    await runnerFor(w, { decisionsProposal: true }).tick();
    const prompt = firstCommand(w);
    for (const s of ["put_page", "decisions/", "approved"]) expect(prompt).toContain(s);
  });

  it("gives other tasks no gbrain instructions", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code" });
    await runnerFor(w).tick();
    expect(firstCommand(w)).not.toContain("put_page");
  });
});

describe("runner: On Hold until a day", () => {
  it("moves the task back to Todo on that day and starts it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const day = new Date(w.clock.now.getTime() + 2 * 24 * 3600_000).toLocaleDateString("sv-SE");
    await w.store.move(t.id, "Backlog", { resumeOn: day });

    expect((await runnerFor(w).tick()).resumed).toEqual([]);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Backlog");

    w.clock.advance(2 * 24 * 3600_000);
    const report = await runnerFor(w).tick();
    expect(report.resumed).toEqual([t.identifier]);
    expect(report.started).toEqual([expect.objectContaining({ task: t.identifier })]);
  });
});
