import { describe, expect, it } from "vitest";
import { createTriage } from "../src/index.ts";
import { world, type World } from "./support.ts";

const KR = "room/KR1-1";
const TRIAGE = { kind: "system", name: "triage" } as const;
const OLD = { outcome: "返信した", acceptance: ["返信がある"], deliverableForm: "Slack" };
const NEW = { outcome: "返信が届いている", agentChecks: ["スレッドに返信がある"], humanChecks: ["文面が失礼でないか"], deliverableForm: "Slack の返信" };

async function board(w: World) {
  await w.store.syncGoals(w.org.id, "okr.yaml", [
    { key: KR, type: "Key Result", kind: "committed", parentKey: null, objectiveKey: null, statement: "s", milestone: null, source: "okr.yaml", version: null },
  ]);
  const triaged = await w.store.createTask(w.org.id, { title: "取引先への返信", definition: OLD, priority: 2 }, TRIAGE);
  const backlog = await w.store.createTask(w.org.id, { title: "agent 利用の集計", definition: OLD, priority: 4, state: "Backlog" }, TRIAGE);
  const verdict = (extra = {}) => JSON.stringify({ type: "result", result: JSON.stringify({ size: "single", goal: null, definition: NEW, priority: 3, work: "other", reason: "r", ...extra }) });
  w.fakes.reply("claude", "-p", { contains: "取引先への返信", stdout: verdict() });
  w.fakes.reply("claude", "-p", { contains: "agent 利用の集計", stdout: verdict({ goal: KR, priority: 2 }) });
  return { triaged, backlog };
}

const triage = (w: World) => createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` });

describe("reshape: one pass of the new shaping over the Triage and Backlog tasks already on the board", () => {
  it("re-drafts definitions, links Goals and re-judges priorities in Triage and Backlog", async () => {
    const w = await world();
    const { triaged, backlog } = await board(w);

    const out = await triage(w).reshape();

    expect(out.map((j) => j.task).sort()).toEqual([triaged.identifier, backlog.identifier]);
    expect((await w.store.getTask(triaged.id))!).toMatchObject({ priority: 3, state: { name: "Triage" } });
    expect((await w.store.getTask(triaged.id))!.definition!.acceptance).toEqual(["agent が確かめる: スレッドに返信がある", "人が判断する: 文面が失礼でないか"]);
    expect((await w.store.getTask(backlog.id))!).toMatchObject({ goal: KR, priority: 2, state: { name: "Backlog" } });
  });

  it("keeps a definition the person approved and a priority the person set", async () => {
    const w = await world();
    const { triaged } = await board(w);
    await w.store.updateTask(triaged.id, { definition: OLD, priority: 1 }); // by the person

    await triage(w).reshape();

    expect((await w.store.getTask(triaged.id))!).toMatchObject({ definition: OLD, priority: 1 });
  });

  it("with dryRun, asks the model but changes nothing and returns what it would do", async () => {
    const w = await world();
    const { triaged, backlog } = await board(w);
    const before = await Promise.all([triaged, backlog].map(async (t) => (await w.store.listEvents(t.id)).length));

    const out = await triage(w).reshape({ dryRun: true });

    expect(out.find((j) => j.task === backlog.identifier)).toMatchObject({ priority: 2, goal: KR });
    expect((await w.store.getTask(backlog.id))!).toMatchObject({ goal: null, priority: 4, definition: OLD });
    expect(await Promise.all([triaged, backlog].map(async (t) => (await w.store.listEvents(t.id)).length))).toEqual(before);
  });

  it("takes at most `limit` tasks, and skips tasks filed for the person as they are or already under a parent", async () => {
    const w = await world();
    await board(w);
    const parent = await w.store.createTask(w.org.id, { title: "雑務の束: 共有の承認(1 件)", labels: ["chore-bundle"], definition: OLD });
    await w.store.createTask(w.org.id, { title: "佐藤さんの Drive 共有リクエスト", parentId: parent.id, labels: ["chore:共有の承認"], state: "Backlog" });

    expect(await triage(w).reshape({ limit: 1 })).toHaveLength(1);
    expect((await triage(w).reshape()).map((j) => j.task)).not.toContain(parent.identifier);
    expect(w.fakes.calls("claude").some((c) => c.args.join(" ").includes("佐藤さんの Drive"))).toBe(false);
  });

  it("with only, re-shapes just the named tasks", async () => {
    const w = await world();
    const { triaged, backlog } = await board(w);

    const out = await triage(w).reshape({ only: [backlog.identifier] });

    expect(out.map((j) => j.task)).toEqual([backlog.identifier]);
    expect((await w.store.getTask(triaged.id))!.priority).toBe(2);
  });

  it("asks a larger model once more when the reply drops the definition", async () => {
    const w = await world();
    const { triaged } = await board(w);
    const broken = JSON.stringify({ type: "result", result: JSON.stringify({ size: "single", goal: null, definition: { outcome: "x" }, priority: 3, work: "other", reason: "r" }) });
    w.fakes.reply("claude", "-p", { contains: "取引先への返信", stdout: broken });

    await triage(w).reshape({ only: [triaged.identifier] }).catch(() => null);

    const calls = w.fakes.calls("claude").filter((c) => c.args.join(" ").includes("取引先への返信"));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args.join(" ")).toContain("--model sonnet");
  });
});
