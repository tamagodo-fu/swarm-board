import { describe, expect, it } from "vitest";
import { createRunner, createSplits, createTriage } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const KR = "room/KR1-1";
const DEF = { outcome: "比較表がある", agentChecks: ["3 社が並ぶ"], humanChecks: ["軸が妥当か"], deliverableForm: "Sheets" };
const children = [
  { title: "競合 3 社の比較表", ...DEF },
  { title: "製品の形の案を 2 つ書く", ...DEF, outcome: "案が 2 つある" },
];

async function proposed(w: World) {
  await w.store.syncGoals(w.org.id, "okr.yaml", [
    { key: KR, type: "Key Result", kind: "committed", parentKey: null, objectiveKey: null, statement: "s", milestone: null, source: "okr.yaml", version: null },
  ]);
  const t = await w.store.createTask(w.org.id, { title: "次の製品の形の設計をする", project: "legal-app", attachments: [{ url: "https://e.com/1", title: "依頼" }] });
  w.fakes.reply("claude", "-p", {
    contains: "次の製品の形",
    stdout: JSON.stringify({ type: "result", result: JSON.stringify({ size: "split", goal: KR, children, definition: DEF, priority: 2, work: "complex-doc", reason: "r" }) }),
  });
  await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` }).draft();
  return t;
}

const splits = (w: World) => createSplits({ store: w.store, org: "EX", stateDir: `${w.fakes.root}/state` });

describe("split: sub-tasks are filed only when the person goes the parent", () => {
  it("files nothing while the parent waits in Triage", async () => {
    const w = await world();
    await proposed(w);

    expect(await splits(w).tick()).toEqual([]);
    expect(await w.store.listTasks(w.org.id)).toHaveLength(1);
  });

  it("files the proposed children under the parent once the person goes it, ready to start, and parks the parent", async () => {
    const w = await world();
    const t = await proposed(w);
    await w.store.act(t.id, "go");

    const filed = await splits(w).tick();

    const parent = (await w.store.getTask(t.id))!;
    expect(filed).toEqual([{ parent: t.identifier, children: ["EX-2", "EX-3"] }]);
    expect(parent).toMatchObject({ state: { name: "Backlog" }, labels: ["split-parent"] });
    const kids = await Promise.all(parent.children.map((id) => w.store.getTask(id)));
    expect(kids.map((k) => [k!.title, k!.state.name, k!.goal, k!.project])).toEqual([
      ["競合 3 社の比較表", "Todo", KR, "legal-app"],
      ["製品の形の案を 2 つ書く", "Todo", KR, "legal-app"],
    ]);
    expect(kids[0]!.definition!.acceptance).toEqual(["agent が確かめる: 3 社が並ぶ", "人が判断する: 軸が妥当か"]);
    expect(await splits(w).tick()).toEqual([]);
  });

  it("drops the proposal when the person goes the parent with a comment: the parent runs as one task and its agent rethinks", async () => {
    const w = await world();
    const t = await proposed(w);
    await w.store.act(t.id, "go", { comment: "そもそもどうするのが最適か考えるところから" });

    expect(await splits(w).tick()).toEqual([]);

    const parent = (await w.store.getTask(t.id))!;
    expect(parent.state.name).toBe("Todo");
    expect(parent.labels).not.toContain("split-proposed");
    expect(parent.children).toEqual([]);
    expect(await splits(w).tick()).toEqual([]);
  });

  it("files the children ready to start even when the parent has no Goal (the person's go already approved them)", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "次の製品の形の設計をする", project: "legal-app", attachments: [{ url: "https://e.com/1", title: "依頼" }] });
    w.fakes.reply("claude", "-p", {
      contains: "次の製品の形",
      stdout: JSON.stringify({ type: "result", result: JSON.stringify({ size: "split", children, definition: DEF, priority: 2, work: "complex-doc", reason: "r" }) }),
    });
    await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` }).draft();
    await w.store.act(t.id, "go");

    await splits(w).tick();

    const kids = await Promise.all((await w.store.getTask(t.id))!.children.map((id) => w.store.getTask(id)));
    expect(kids.map((k) => k!.state.name)).toEqual(["Todo", "Todo"]);
  });

  it("files nothing when the person archived the parent", async () => {
    const w = await world();
    const t = await proposed(w);
    await w.store.act(t.id, "archive");

    expect(await splits(w).tick()).toEqual([]);
    expect(await w.store.listTasks(w.org.id, { includeCanceled: true })).toHaveLength(1);
  });

  it("never starts an agent on a parent whose split is proposed or filed", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await proposed(w);
    await w.store.act(t.id, "go");
    const runner = createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

    const before = await runner.tick();
    expect(before.started.map((s) => s.task)).not.toContain(t.identifier);

    await splits(w).tick();
    const after = await runner.tick();
    expect(after.started.map((s) => s.task).sort()).toEqual(["EX-2", "EX-3"]);
  });
});
