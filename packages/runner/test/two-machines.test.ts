// One ledger, two runners: the main one (a VM, say) leaves some tasks to another machine (`runner.elsewhere`), and
// that machine's runner (`runner.only`) starts just those. Each touches only its own panes: herdr pane ids are
// per machine, so the same id on the other one is another agent.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDelivery, createMessageSink, createRunner } from "../src/index.ts";
import { paneHere } from "../src/machine.ts";
import { launchScripts, mkProject, world, type World } from "./support.ts";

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

/** A task the other machine's runner started in its pane `pane`, while this machine has an idle agent at that id. */
async function runningThere(w: World, input: Parameters<World["todo"]>[0], pane: string) {
  const t = await w.todo(input);
  await w.store.claimTask(t.id, { agent: "claude-code", herdrWorkspace: "w1", herdrPane: pane });
  const [ws] = pane.split(":");
  w.fakes.seedHerdr({ workspaces: [{ workspace_id: ws!, label: "elsewhere" }], tabs: [{ tab_id: pane.replace(":p", ":t"), workspace_id: ws!, label: "another" }] });
  w.fakes.setAgent(pane, "claude", "idle");
  return t;
}

const prompted = (w: World, pane: string) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "prompt" && c.args[2] === pane);
const STALL = { idleMs: 1000, afterNudgeMs: 1000 };

describe("the main runner, with a project run on another machine", () => {
  it("leaves that project's tasks in Todo, as it does a delegate of another machine", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    mkProject(w.home, "src", "board-dev");
    const there = await w.todo({ project: "board-dev" });
    const here = await w.todo();

    const report = await runnerFor(w, { elsewhere: ["board-dev"] }).tick();

    expect(report.started.map((s) => s.task)).toEqual([here.identifier]);
    expect(report.skipped).toEqual([{ task: there.identifier, reason: "elsewhere" }]);
    expect((await w.store.getTask(there.id))!.state.name).toBe("Todo");
  });

  it("does not count the other machine's runs against its own slots", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await runningThere(w, { project: "board-dev" }, "w1:p1");
    const here = await w.todo();

    const report = await runnerFor(w, { elsewhere: ["board-dev"], maxConcurrent: 1 }).tick();

    expect(report.started.map((s) => s.task)).toEqual([here.identifier]);
  });

  it("never nudges, stops or keeps a pane of the other machine, even one with an id it also has", async () => {
    const w = await world();
    const t = await runningThere(w, { project: "board-dev" }, "w1:p1");
    const runner = runnerFor(w, { elsewhere: ["board-dev"], stalled: STALL });

    for (let i = 0; i < 4; i++) {
      await runner.tick();
      w.clock.advance(1500);
    }

    expect(prompted(w, "w1:p1")).toEqual([]);
    const task = (await w.store.getTask(t.id))!;
    expect(task.state.name).toBe("In Progress");
    expect(task.runs.map((r) => r.status)).toEqual(["running"]);
  });
});

describe("the runner of the other machine (runner.only)", () => {
  it("starts just its tasks, with its agents (a delegate it is named by is no agent), and leaves the rest to the main runner without a word", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    mkProject(w.home, "src", "board-dev");
    const byProject = await w.todo({ project: "board-dev" });
    const byDelegate = await w.todo({ delegate: "claude-code-mac" });
    await w.todo();

    const report = await runnerFor(w, { only: ["claude-code-mac", "board-dev"], agents: ["claude-code"] }).tick();

    expect(report.started.map((s) => [s.task, s.agent])).toEqual([
      [byProject.identifier, "claude-code"],
      [byDelegate.identifier, "claude-code"],
    ]);
    expect(report.skipped).toEqual([]);
    expect(launchScripts(w).every((s) => s.includes("claude"))).toBe(true);
    expect((await w.store.getTask(byDelegate.id))!.delegate).toBe("claude-code-mac");
  });

  it("does not count the main runner's runs, nor touch their panes", async () => {
    const w = await world();
    mkProject(w.home, "src", "board-dev");
    const main = await runningThere(w, {}, "w1:p1");
    const mine = await w.todo({ project: "board-dev" });
    const runner = runnerFor(w, { only: ["board-dev"], maxConcurrent: 1, stalled: STALL });

    const report = await runner.tick();
    for (let i = 0; i < 3; i++) {
      w.clock.advance(1500);
      await runner.tick();
    }

    expect(report.started.map((s) => s.task)).toEqual([mine.identifier]);
    expect(prompted(w, "w1:p1")).toEqual([]);
    expect((await w.store.getTask(main.id))!.runs.map((r) => r.status)).toEqual(["running"]);
  });
});

describe("the other machine's stand-ins", () => {
  it("returns a task named by its machine to Claude Code once the limit is gone, as the main runner does", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code-mac" });
    await w.store.claimTask(t.id, { agent: "codex", herdrWorkspace: "w1", herdrPane: "w1:p1" });

    const report = await runnerFor(w, { only: ["claude-code-mac"], agents: ["claude-code"], codexOnClaudeLimit: true }).tick();

    expect(report.started.map(({ task, agent }) => ({ task, agent }))).toEqual([{ task: t.identifier, agent: "claude-code" }]);
    expect((await w.store.listEvents(t.id)).filter((e) => e.type === "stopped").at(-1)?.body).toContain("Claude Code");
  });

  it("leaves a run on one of its own agents alone: Codex there is no stand-in", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code-mac" });
    await w.store.claimTask(t.id, { agent: "codex", herdrWorkspace: "w1", herdrPane: "w1:p1" });

    await runnerFor(w, { only: ["claude-code-mac"], agents: ["claude-code", "codex"], codexOnClaudeLimit: true }).tick();

    expect((await w.store.listEvents(t.id)).filter((e) => e.type === "stopped")).toEqual([]);
  });
});

describe("the running pane of a task, as every way of typing into it sees it", () => {
  it("is none for a task the other machine runs, though its run names a pane", async () => {
    const w = await world();
    const there = await runningThere(w, { project: "board-dev" }, "w1:p1");
    const task = (await w.store.getTask(there.id))!;

    expect(paneHere(task, { elsewhere: ["board-dev"] })).toBeNull();
    expect(paneHere(task, {})).toBe("w1:p1");
    expect(paneHere(task, { only: ["board-dev"] })).toBe("w1:p1");
  });
});

describe("the person's words for a task the other machine runs", () => {
  const keys = (w: World, pane: string) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "send-keys" && c.args[2] === pane);

  it("are kept in the ledger, not typed or sent as keys into this machine's pane of the same id (the server's sink)", async () => {
    const w = await world();
    const t = await runningThere(w, { delegate: "claude-code-mac" }, "w1:p1");
    const orgs = join(w.fakes.root, "orgs");
    mkdirSync(join(orgs, "ex"), { recursive: true });
    writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify({ runner: { elsewhere: ["claude-code-mac"] } }));
    const sink = createMessageSink({ store: w.store, env: { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgs }, stateDir: `${w.fakes.root}/state` });
    const base = { id: "m1", orgId: w.org.id, createdAt: w.clock.now.toISOString(), model: null };
    const to = { kind: "task" as const, taskId: t.id, identifier: t.identifier, agent: "claude-code-mac" };

    const said = await sink.send({ ...base, kind: "say", to, body: "use the 11/12 thread" });
    const stopped = await sink.send({ ...base, kind: "stop", to, body: "" });

    expect(said).toMatchObject({ delivered: "ledger", notice: expect.stringContaining("別のマシン") });
    expect(stopped).toMatchObject({ delivered: "ledger", notice: expect.stringContaining("別のマシン") });
    expect(prompted(w, "w1:p1")).toEqual([]);
    expect(keys(w, "w1:p1")).toEqual([]);
  });

  it("are kept in the task history by the input box and the Chief of Staff's route, with no pane typed into", async () => {
    const w = await world();
    const t = await runningThere(w, { project: "board-dev" }, "w1:p1");
    const orgs = join(w.fakes.root, "orgs");
    mkdirSync(join(orgs, "ex"), { recursive: true });
    writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify({ runner: { elsewhere: ["board-dev"] } }));
    const delivery = createDelivery({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgs }, stateDir: `${w.fakes.root}/state` });

    const out = await delivery.send({ to: { kind: "task", task: t.identifier }, text: "use the 11/12 thread" });

    expect(out).toMatchObject({ delivered: "ledger", task: t.identifier, notice: expect.stringContaining("別のマシン") });
    expect((await w.store.listEvents(t.id)).at(-1)).toMatchObject({ type: "comment", body: "use the 11/12 thread" });
    expect(prompted(w, "w1:p1")).toEqual([]);
  });
});
