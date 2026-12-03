import { describe, expect, it } from "vitest";
import { createChiefOfStaff } from "../src/index.ts";
import { concordance, chiefOfStaffCases } from "../src/chief-of-staff-cases.ts";
import { DEF, world, type World } from "./support.ts";

const MIN = 60_000;
/** A Triage task the person can go ahead with (core wants the source attached). */
const READY = { definition: DEF, attachments: [{ url: "https://example.com/src", title: "src" }] };
const state = (w: World) => `${w.fakes.root}/state`;
const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: state(w), now: () => w.clock.now });

function replies(w: World, reply: Record<string, unknown>) {
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s", result: JSON.stringify({ order: [], say: "", route: { kind: "none" }, ...reply }) }) });
}

/** The person says `text` in the Inbox and the Chief of Staff (on a fake model) answers with `reply`. */
async function says(w: World, text: string, reply: Record<string, unknown>) {
  replies(w, reply);
  await w.store.addOrgMessage(w.org.id, { author: "you", body: text });
  w.clock.advance(MIN);
  await chiefOfStaff(w).catchUp();
}

const cases = (w: World, withLog = true) =>
  chiefOfStaffCases({ store: w.store, org: "EX", stateDir: withLog ? state(w) : undefined, since: "2026-01-01", until: "2027-01-01", now: w.clock.now });
const routeCase = async (w: World) => (await cases(w)).find((c) => c.kind === "route")!;

describe("the Chief of Staff's answer key: route", () => {
  it("a new task the person went ahead with was right", async () => {
    const w = await world();
    await says(w, "経費の申請を出しておいて", { say: "起票しました", route: { kind: "new_task", title: "経費の申請" } });
    const [t] = await w.store.listTasks(w.org.id);
    await w.store.updateTask(t!.id, READY);
    await w.store.act(t!.id, "go");

    const c = await routeCase(w);

    expect(c.said.route).toEqual({ kind: "new_task", task: t!.identifier });
    expect(c.gold.route).toMatchObject({ value: "new_task" });
    expect(c.input.text).toBe("経費の申請を出しておいて");
  });

  /** The Chief of Staff files a task from a message; the person then handles it. */
  async function filedBySay(w: World) {
    await says(w, "来週の予定ってどうなってる?", { say: "起票しました", route: { kind: "new_task", title: "来週の予定" } });
    const [t] = await w.store.listTasks(w.org.id);
    await w.store.updateTask(t!.id, READY);
    return t!;
  }

  it("a new task the person archived, or marked done before any go, was wrong", async () => {
    for (const action of ["archive", "done"] as const) {
      const w = await world();
      const t = await filedBySay(w);
      await w.store.act(t.id, action);

      expect((await routeCase(w)).gold.route, action).toMatchObject({ not: "new_task" });
    }
  });

  it("a new task marked done after the go was right", async () => {
    const w = await world();
    const t = await filedBySay(w);
    await w.store.move(t.id, "In Progress");
    await w.store.act(t.id, "done");

    expect((await routeCase(w)).gold.route).toMatchObject({ value: "new_task" });
  });

  it("an action the person took back says nothing", async () => {
    const w = await world();
    const t = await filedBySay(w);
    await w.store.act(t.id, "done");
    await w.store.undo(w.org.id);

    expect((await routeCase(w)).gold.route).toBeUndefined();
  });

  it("a reject says nothing about the filing, its comment is kept, and what the person does next counts", async () => {
    const w = await world();
    await says(w, "来週の予定ってどうなってる?", { say: "起票しました", route: { kind: "new_task", title: "来週の予定" } });
    const [t] = await w.store.listTasks(w.org.id);
    await w.store.updateTask(t!.id, READY);
    await w.store.act(t!.id, "reject", { comment: "質問しただけ。答えて" });

    const c = await routeCase(w);

    expect(c.gold.route).toBeUndefined();
    expect(c.notes).toEqual(["rejected: 質問しただけ。答えて"]);

    await w.store.act(t!.id, "archive");

    const after = await routeCase(w);
    expect(after.gold.route).toMatchObject({ not: "new_task" });
    expect(after.notes).toEqual(["rejected: 質問しただけ。答えて"]);
  });

  it("the read is the same without the log: the reply names the task", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "羽田さんへの返信", ...READY });
    w.clock.advance(MIN);
    await says(w, "羽田さんの件、話は聞く方向で下書きを直して", { say: `${t.identifier} のタスクに渡しました`, route: { kind: "task", task: t.identifier } });
    w.clock.advance(60 * MIN);

    const c = (await cases(w, false)).find((x) => x.kind === "route")!;

    expect(c.said.route).toEqual({ kind: "task", task: t.identifier });
    expect(c.gold.route).toEqual({ value: "task", task: t.identifier, source: "本人が言い直さなかった" });
  });

  it("a message the person said again with a correction: the route and the say were wrong", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "取締役会の資料", ...READY });
    await says(w, "資料の件どうなった?", { say: `${t.identifier} は手つかずです`, route: { kind: "none" } });
    w.clock.advance(5 * MIN);
    await says(w, "違う、部門長向けの skill 配布のほう", { say: "失礼しました" });

    const c = await routeCase(w);

    expect(c.gold.route).toMatchObject({ not: "none" });
    expect(c.gold.say?.correction).toBe("違う、部門長向けの skill 配布のほう");
  });

  it("an answer after which the person filed the same thing themselves should have been a new task", async () => {
    const w = await world();
    await says(w, "skill の社内共有方法のベスプラを調べたい", { say: "見当たりません", route: { kind: "none" } });
    w.clock.advance(60 * MIN);
    await w.store.createTask(w.org.id, { title: "skill の社内共有方法のベスプラを調べる" }, { kind: "human", name: "you" });

    expect((await routeCase(w)).gold.route?.value).toBe("new_task");
  });
});

describe("the Chief of Staff's answer key: order", () => {
  it("the order the person handled things, against the order the Chief of Staff logged and the inbox it saw", async () => {
    const w = await world();
    const a = await w.store.createTask(w.org.id, { title: "契約書の確認", ...READY });
    const b = await w.store.createTask(w.org.id, { title: "資料の確認", ...READY });
    replies(w, { order: [b.identifier, a.identifier] });
    await chiefOfStaff(w).run({ kind: "event" });
    w.clock.advance(MIN);
    await w.store.act(a.id, "go");
    w.clock.advance(2 * MIN);
    await w.store.act(b.id, "archive", { comment: "不要" });

    const c = (await cases(w)).find((x) => x.kind === "order")!;

    expect(c.gold.order?.value).toEqual([a.identifier, b.identifier]);
    expect(c.said.order).toEqual([b.identifier, a.identifier]);
    expect(c.input.views.map((v) => v.identifier).sort()).toEqual([a.identifier, b.identifier].sort());
    expect(c.notes).toEqual([`${b.identifier} archived: 不要`]);
  });

  it("without a logged run, the inbox is rebuilt from the ledger; decisions far apart are separate sessions", async () => {
    const w = await world();
    const a = await w.store.createTask(w.org.id, { title: "A", ...READY });
    const b = await w.store.createTask(w.org.id, { title: "B", ...READY });
    const c = await w.store.createTask(w.org.id, { title: "C", ...READY });
    await w.store.act(b.id, "go");
    w.clock.advance(MIN);
    await w.store.act(a.id, "go");
    w.clock.advance(3 * 60 * MIN);
    await w.store.act(c.id, "go");

    const [only, ...rest] = (await cases(w, false)).filter((x) => x.kind === "order");

    expect(rest).toEqual([]);
    expect(only!.gold.order?.value).toEqual([b.identifier, a.identifier]);
    // Oldest waiting first, not in the handled order (that would give the answer away).
    expect(only!.input.views.map((v) => [v.identifier, v.kind])).toEqual([[a.identifier, "definition"], [b.identifier, "definition"]]);
    expect(only!.said.order).toBeUndefined();
  });

  it("concordance counts the pairs put the same way round", () => {
    expect(concordance(["A", "B", "C"], ["A", "B", "C"])).toBe(1);
    expect(concordance(["C", "B", "A"], ["A", "B", "C"])).toBe(0);
    expect(concordance(["B", "A", "C"], ["A", "B", "C"])).toBeCloseTo(2 / 3);
    expect(concordance(["A"], ["A", "B"])).toBe(1); // missing ones go last
  });
});
