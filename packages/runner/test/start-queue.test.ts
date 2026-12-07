import { describe, expect, it } from "vitest";
import { readStartQueue, startLine, startStatus } from "@swarm-board/cli";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const runnerFor = (w: World, maxConcurrent: number) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now, maxConcurrent });

describe("runner: the start line file", () => {
  it("writes what runs (with its tab) and what waits, in the order it starts them, with the reason", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const a = await w.todo({ priority: 1 });
    const b = await w.todo({ priority: 2 });
    const c = await w.todo({ priority: 3 });
    w.clock.advance(1000); // touched last: first in line among the Urgent
    const lost = await w.todo({ priority: 1, project: "nowhere" });

    await runnerFor(w, 1).tick();

    const q = readStartQueue(stateDir(w), "EX")!;
    expect(q).toMatchObject({ org: "EX", at: w.clock.now.toISOString(), maxConcurrent: 1 });
    expect(q.running).toEqual([{ taskId: a.id, identifier: a.identifier, agent: "claude-code", tab: "w9:t1", workspace: "w9" }]);
    expect(q.waiting).toEqual([
      { taskId: lost.id, identifier: lost.identifier, position: 1, reason: "no_project_dir" },
      { taskId: b.id, identifier: b.identifier, position: 2, reason: "capacity" },
      { taskId: c.id, identifier: c.identifier, position: 3, reason: "capacity" },
    ]);
  });

  it("says 「起動待ち: N 番目」 for a waiting task, then 「起動しました」 once a slot frees and it starts", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const a = await w.todo();
    const b = await w.todo();
    const runner = runnerFor(w, 1);
    await runner.tick();

    const waiting = startStatus((await w.store.getTask(b.id))!, readStartQueue(stateDir(w), "EX"));
    expect(startLine(waiting!)).toBe(`起動待ち: 1 番目(同時 1 本が動作中: ${a.identifier})`);

    w.clock.advance(1000);
    await w.store.openAsk(a.id, { agent: "claude-code", kind: "question", payload: { question: "どっち?" } });
    await runner.tick();

    const started = startStatus((await w.store.getTask(b.id))!, readStartQueue(stateDir(w), "EX"));
    expect(startLine(started!)).toBe("起動しました(herdr の tab w9:t2 · claude-code)");
    // the one asking holds its tab but not a slot
    expect(readStartQueue(stateDir(w), "EX")!.running.map((r) => r.identifier)).toEqual([b.identifier]);
  });

  it("says a task whose delegate runs on another machine is not this runner's to start", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code-mac" });
    await createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now, elsewhere: ["claude-code-mac"] }).tick();

    const waiting = startStatus((await w.store.getTask(t.id))!, readStartQueue(stateDir(w), "EX"));
    expect(startLine(waiting!)).toBe("起動待ち: 担当名か project が別のマシンの runner に回っているので、そちらが起動します");
  });

  it("says the runner has not looked yet when the task changed after the file was written", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await runnerFor(w, 1).tick();
    w.clock.advance(1000);
    const t = await w.todo();

    expect(startStatus(t, readStartQueue(stateDir(w), "EX"))).toEqual({ kind: "pending" });
  });
});
