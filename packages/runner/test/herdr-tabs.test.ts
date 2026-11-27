// Which of the runner's herdr tabs a tick closes: every tab whose run is no longer the task's current run,
// except one whose agent still waits on the human's answer. The human's tabs are never touched.
import { leaveLateNote } from "@swarm-board/guard";
import { ops } from "@swarm-board/cli";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;

function runnerFor(w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) {
  return createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now, ...extra });
}

async function startedIn(w: World) {
  mkProject(w.home, "src", "legal-app");
  const t = await w.todo({ delegate: "claude-code" });
  await runnerFor(w).tick();
  // The human opens their own tab in the same workspace.
  w.fakes.seedHerdr({ workspaces: [], tabs: [{ tab_id: "w9:t7", workspace_id: "w9", label: "notes" }] });
  return t;
}
const tabIds = (w: World) => w.fakes.herdr().tabs.map((x) => x.tab_id);

describe("closing the tab of a run that is no longer the task's current run", () => {
  it("closes the tab once the agent submitted (In Review), even from a runner started later", async () => {
    const w = await world();
    const t = await startedIn(w);
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "draft" } });

    // A restarted runner (a new process) still knows the tabs it opened.
    const report = await runnerFor(w).tick();

    expect(report.closed).toEqual(["w9:t1"]);
    expect(tabIds(w)).toEqual(["w9:t7"]);
  });

  it("closes the tab of a run whose lease expired, when the task cannot start again yet", async () => {
    const w = await world();
    const t = await startedIn(w);
    w.clock.advance(11 * 60_000);

    const report = await runnerFor(w, { maxConcurrent: 0 }).tick();

    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
    expect(report.closed).toEqual(["w9:t1"]);
    expect(tabIds(w)).toEqual(["w9:t7"]);
  });

  it("keeps the tab of the task's current run while it is In Progress", async () => {
    const w = await world();
    await startedIn(w);

    const report = await runnerFor(w).tick();

    expect(report.closed).toEqual([]);
    expect(tabIds(w)).toEqual(["w9:t1", "w9:t7"]);
  });

  it("keeps the tab whose agent waits on the human's answer (the answer is typed into that pane)", async () => {
    const w = await world();
    const t = await startedIn(w);
    const run = (await w.store.getTask(t.id))!.runs[0]!;
    const ask = await w.store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: "A 社? B 社?" }, runId: run.id });
    leaveLateNote(stateDir(w), { askId: ask.id, taskId: t.id, runId: run.id, event: "PreToolUse" });
    // The agent is still there, so the runner keeps its lease; a lapsed run's question would be canceled.
    w.fakes.setAgent("w9:p1", "claude", "idle");
    w.clock.advance(11 * 60_000);

    const report = await runnerFor(w, { maxConcurrent: 0 }).tick();

    expect(report.closed).toEqual([]);
    expect(tabIds(w)).toEqual(["w9:t1", "w9:t7"]);
  });
});

describe("after feedback, the new run starts in a fresh pane and still takes over", () => {
  it("its first prompt has what the submitted run handed in through sb submit", async () => {
    const w = await world();
    const t = await startedIn(w);
    await ops.submit({ store: w.store, org: "EX" }, t.identifier, "claude-code", { output: { body: "契約書の 3 条までの要約" } });
    const runner = runnerFor(w);
    expect((await runner.tick()).closed).toEqual(["w9:t1"]);
    await w.store.act(t.id, "go", { comment: "4 条も" });

    const report = await runner.tick();

    expect(report.started).toEqual([expect.objectContaining({ task: t.identifier, tab: "w9:t8" })]);
    const run = w.fakes.calls("herdr").filter((c) => c.args[0] === "pane" && c.args[1] === "run").at(-1)!;
    const script = /^sh '([^']+)'$/.exec(run.args.slice(3).join(" "))![1]!;
    expect(readFileSync(script, "utf8")).toContain("契約書の 3 条までの要約");
  });
});
