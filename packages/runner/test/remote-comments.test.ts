// What the person says on another machine about a task whose agent runs here: this machine's runner types it into the
// agent's pane, once, as the server does for what is said on this one.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { leaveRemoteComment, listRemoteComments } from "@swarm-board/cli";
import { createMessageSink, createRunner } from "../src/index.ts";
import { world, type World } from "./support.ts";

const stateDir = (w: World) => join(w.fakes.root, "state");
const runnerFor = (w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now, ...extra });

/** A task whose agent runs in `pane`. */
async function running(w: World, pane: string, input: Parameters<World["todo"]>[0] = {}) {
  const t = await w.todo(input);
  await w.store.claimTask(t.id, { agent: "claude-code", herdrWorkspace: pane.split(":")[0]!, herdrPane: pane });
  const ws = pane.split(":")[0]!;
  w.fakes.seedHerdr({ workspaces: [{ workspace_id: ws, label: "swarm-board" }], tabs: [{ tab_id: pane.replace(":p", ":t"), workspace_id: ws, label: t.identifier }] });
  w.fakes.setAgent(pane, "claude", "working");
  return t;
}

/** The person's comment, noted as when it comes over the link. */
async function sayThere(w: World, taskId: string, text: string) {
  w.clock.advance(1000);
  leaveRemoteComment(stateDir(w), await w.store.comment(taskId, text));
}

const typed = (w: World) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "prompt").map((c) => c.args.slice(2));
const noted = (w: World) => listRemoteComments(stateDir(w)).map((c) => c.text);

describe("what the person says on another machine about a task that runs here", () => {
  it("is typed into the agent's pane, in order and once", async () => {
    const w = await world();
    const t = await running(w, "w1:p1");
    await sayThere(w, t.id, "use the 11/12 thread");
    await sayThere(w, t.id, "and keep it short");
    const runner = runnerFor(w);

    const report = await runner.tick();
    await runner.tick();

    expect(typed(w)).toEqual([["w1:p1", "use the 11/12 thread"], ["w1:p1", "and keep it short"]]);
    expect(report.relayed).toEqual([t.identifier, t.identifier]);
    expect(noted(w)).toEqual([]);
  });

  it("waits, with what was said after it, while the pane does not take it", async () => {
    const w = await world();
    const t = await running(w, "w1:p1");
    await sayThere(w, t.id, "use the 11/12 thread");
    await sayThere(w, t.id, "and keep it short");
    w.fakes.setAgent("w1:p1", "claude", "blocked");
    const runner = runnerFor(w);

    await runner.tick();
    expect(typed(w)).toEqual([]);
    expect(noted(w)).toEqual(["use the 11/12 thread", "and keep it short"]);

    w.fakes.setAgent("w1:p1", "claude", "working");
    await runner.tick();
    expect(typed(w).map((c) => c[1])).toEqual(["use the 11/12 thread", "and keep it short"]);
  });

  it("is not typed when it was the answer to the ask the agent waited on", async () => {
    const w = await world();
    const t = await running(w, "w1:p1");
    const run = (await w.store.getTask(t.id))!.lease!.runId;
    const ask = await w.store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: "which thread?" }, runId: run });
    const runner = runnerFor(w);
    await sayThere(w, t.id, "the 11/12 one");

    await runner.tick(); // between the comment and the answer it becomes
    expect(noted(w)).toEqual(["the 11/12 one"]);
    await w.store.act(t.id, "go", { comment: "the 11/12 one", askId: ask.id });
    await runner.tick();

    expect(typed(w)).toEqual([]);
    expect(noted(w)).toEqual([]);
  });

  it("is dropped when nothing runs the task here: its agent's first prompt will have it, or another machine does", async () => {
    const w = await world();
    const waiting = await w.todo({ project: "no-such-folder" });
    await sayThere(w, waiting.id, "not started yet");
    const other = await running(w, "w1:p1", { project: "board-dev" });
    await sayThere(w, other.id, "for the other machine");

    await runnerFor(w, { elsewhere: ["board-dev"] }).tick();

    expect(typed(w)).toEqual([]);
    expect(noted(w)).toEqual([]);
  });

  it("is dropped when the agent started after it was said", async () => {
    const w = await world();
    const t = await w.todo({ project: "no-such-folder" });
    await sayThere(w, t.id, "before it starts");
    w.clock.advance(1000);
    await w.store.claimTask(t.id, { agent: "claude-code", herdrWorkspace: "w1", herdrPane: "w1:p1" });

    await runnerFor(w).tick();

    expect(typed(w)).toEqual([]);
    expect(noted(w)).toEqual([]);
  });

  it("the machine it is said on tells the person that the other one passes it on, and types nothing", async () => {
    const w = await world();
    const t = await running(w, "w1:p1");
    writeFileSync(join(w.fakes.root, "ledgers.json"), JSON.stringify({ orgs: { EX: "ssh://board-host" } }));
    const sink = createMessageSink({ store: w.store, env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORGS_DIR: join(w.fakes.root, "orgs") }, stateDir: stateDir(w) });
    const base = { id: "m1", orgId: w.org.id, createdAt: w.clock.now.toISOString(), model: null };
    const to = { kind: "task" as const, taskId: t.id, identifier: t.identifier, agent: "claude-code" };

    expect(await sink.send({ ...base, kind: "say", to, body: "use the 11/12 thread" })).toEqual({ delivered: "ledger", notice: expect.stringContaining("まもなく pane に届けます") });
    expect(await sink.send({ ...base, kind: "stop", to, body: "" })).toEqual({ delivered: "ledger", notice: expect.stringContaining("まもなく tab を閉じます") });
    expect(typed(w)).toEqual([]);
  });
});
