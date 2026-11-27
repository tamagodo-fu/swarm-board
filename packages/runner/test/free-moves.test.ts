// What the runner does after the human moved a task off the usual route.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { startStatus } from "@swarm-board/cli";
import { createRunner, createSplits, createTriage } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const runnerFor = (w: World) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now });
const launched = (w: World) =>
  w.fakes.calls("herdr").filter((c) => c.args[1] === "run").map((c) => readFileSync(/sh '([^']+)'/.exec(c.args.slice(3).join(" "))![1]!, "utf8"));

async function running(w: World) {
  mkProject(w.home, "src", "legal-app");
  const runner = runnerFor(w);
  const t = await w.todo({ delegate: "claude-code" });
  await runner.tick();
  // another tab, so the workspace outlives the task's
  w.fakes.seedHerdr({ workspaces: [], tabs: [{ tab_id: "w9:t7", workspace_id: "w9", label: "notes" }] });
  return { runner, t };
}

describe("runner: after the human's moves", () => {
  it.each(["Backlog", "Done", "In Review", "Triage"] as const)("closes the tab of a running task moved to %s, and does not start it again", async (to) => {
    const w = await world();
    const { runner, t } = await running(w);

    await w.store.move(t.id, to);
    const report = await runner.tick();

    expect(report.closed).toEqual(["w9:t1"]);
    expect(report.started).toEqual([]);
    expect((await w.store.getTask(t.id))!.state.name).toBe(to);
  });

  it("starts a running task moved to Todo again in a new tab, with the reason as its feedback", async () => {
    const w = await world();
    const { runner, t } = await running(w);

    await w.store.move(t.id, "Todo", { comment: "やり直して" });
    await w.store.comment(t.id, "やり直して"); // as the board and sb keep a move's comment
    const report = await runner.tick();

    expect(report.closed).toEqual(["w9:t1"]);
    expect(report.started).toHaveLength(1);
    expect(launched(w).at(-1)).toContain("やり直して");
  });

  it("leaves an In Progress the human placed by hand: not started, not returned to Todo, not 'waiting to start'", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const runner = runnerFor(w);
    const t = await w.todo();
    const moved = await w.store.move(t.id, "In Progress");

    for (let i = 0; i < 3; i++) {
      w.clock.advance(60 * 60_000);
      expect((await runner.tick()).started).toEqual([]);
    }

    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
    expect(startStatus(moved, null)).toBeNull();
  });

  it("starts a Todo without a definition, telling the agent to work from the title and description", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.store.createTask(w.org.id, { title: "Reply to legal", project: "legal-app", state: "Todo" });

    const report = await runnerFor(w).tick();

    expect(report.started).toEqual([expect.objectContaining({ task: t.identifier })]);
    expect(launched(w)[0]).toContain("has no definition");
  });

  it("does not file a split parent's children when the parent was only placed in In Progress", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "parent", labels: ["split-proposed"] });
    await w.store.move(t.id, "In Progress");

    expect(await createSplits({ store: w.store, org: "EX", stateDir: stateDir(w) }).tick()).toEqual([]);
    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
  });

  it.each([
    ["just-do", { route: "just-do", routeReason: "やるだけ", priority: 3 }],
    ["Low", { priority: 4 }],
  ])("triage leaves a task the human put back in Triage there, even when it judges it %s", async (_, verdict) => {
    const w = await world();
    const source = [{ url: "https://example.com/source", title: "source" }];
    const t = await w.store.createTask(w.org.id, { title: "戻される雑務", attachments: source });
    await w.store.move(t.id, "Backlog");
    await w.store.move(t.id, "Triage");
    const definition = { outcome: "o", agentChecks: ["a"], humanChecks: ["h"], deliverableForm: "f" };
    w.fakes.reply("claude", "-p", {
      contains: "戻される雑務",
      stdout: JSON.stringify({ type: "result", result: JSON.stringify({ definition, reason: "r", ...verdict }) }),
    });

    const judged = await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w) }).draft();

    expect(judged).toHaveLength(1);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
  });
});
