import { describe, expect, it } from "vitest";
import { createTriage } from "../src/index.ts";
import { casesOf } from "../src/judgment-cases.ts";
import { world, type World } from "./support.ts";

const KR = "room/KR1-1";
const DEF = { outcome: "比較表が共有されている", agentChecks: ["表に 3 社が並ぶ"], humanChecks: ["比較の軸が妥当か"], deliverableForm: "Google Sheets" };
const verdict = (extra: Record<string, unknown> = {}) => ({ size: "single", initiative: null, definition: DEF, priority: 3, highBecause: null, work: "other", model: "sonnet", effort: "medium", route: "define", routeReason: "本人の判断が要る", reason: "チーム内", ...extra });

async function withInitiative(w: World) {
  await w.store.importInitiatives(w.org.id, [
    { key: KR, name: "80% が agent に任せる" },
  ]);
}

/** A Triage task judged by the real triage on a fake model's reply. */
async function judged(w: World, title: string, reply: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const t = await w.store.createTask(w.org.id, { title, attachments: [{ url: "https://example.com/src", title: "src" }], ...extra });
  w.fakes.reply("claude", "-p", { contains: title, stdout: JSON.stringify({ type: "result", result: JSON.stringify(verdict(reply)) }) });
  await createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).draft();
  return t;
}

async function cases(w: World, id: string) {
  const task = (await w.store.getTask(id))!;
  return casesOf(task, await w.store.listEvents(id), "2026-01-01", "2027-01-01");
}

describe("answer key: what the person's handling says triage should have judged", () => {
  it("a definition the person went with as it was: triage's priority, Initiative, size and definition were right", async () => {
    const w = await world();
    await withInitiative(w);
    const t = await judged(w, "週次集計", { initiative: KR, priority: 2 });
    await w.store.act(t.id, "go");

    const [c] = await cases(w, t.id);

    expect(c!.triage).toMatchObject({ priority: 2, initiative: KR, size: "single", route: "define", model: "sonnet", effort: "medium" });
    expect(c!.gold.priority).toMatchObject({ value: 2 });
    expect(c!.gold.initiative?.value).toBe(KR);
    expect(c!.gold.size?.value).toBe("single");
    expect(c!.gold.definition?.value.outcome).toBe("比較表が共有されている");
    expect(c!.gold.routing).toBeUndefined();
    // What triage saw: nothing it added afterwards.
    expect(c!.input.task).toMatchObject({ initiative: null, definition: null, priority: 0 });
  });

  it("a chore triage ran at once was judged a batch", async () => {
    const w = await world();
    const t = await judged(w, "共有リクエスト", { size: "batch", batchKind: "共有の承認" });

    const [c] = await cases(w, t.id);

    expect(c!.triage).toMatchObject({ size: "batch", route: "just-do" });
  });

  it("the person's new priority and Initiative are the answer", async () => {
    const w = await world();
    await withInitiative(w);
    const t = await judged(w, "経費の申請", { priority: 3 });
    await w.store.updateTask(t.id, { priority: 1, initiative: KR });

    const [c] = await cases(w, t.id);

    expect(c!.gold.priority).toMatchObject({ value: 1 });
    expect(c!.gold.initiative).toMatchObject({ value: KR });
  });

  it("a rejected definition says the task needed the person (define), keeps the comment, and has no definition answer", async () => {
    const w = await world();
    const t = await judged(w, "issue の割り当て", {});
    await w.store.act(t.id, "reject", { comment: "本当にこれ必要?もっかい考えて" });

    const [c] = await cases(w, t.id);

    expect(c!.gold.routing).toMatchObject({ value: "define" });
    expect(c!.gold.definition).toBeUndefined();
    expect(c!.notes).toEqual(["rejected: 本当にこれ必要?もっかい考えて"]);
  });

  it("an archive is Low, unless it was archived for being done elsewhere or filed twice", async () => {
    const w = await world();
    const a = await judged(w, "wiki の整理", { priority: 2 });
    const b = await judged(w, "skill の共有", { priority: 2 });
    await w.store.act(a.id, "archive", { comment: "これは不要" });
    await w.store.act(b.id, "archive", { comment: "別のタスクと重複している" });

    expect((await cases(w, a.id))[0]!.gold.priority).toMatchObject({ value: 4 });
    expect((await cases(w, b.id))[0]!.gold.priority).toBeUndefined();
  });

  it("a go comment the agent absorbed by rewriting the definition: the rewrite is the answer", async () => {
    const w = await world();
    const t = await judged(w, "資料づくり", {}, { project: "p" });
    await w.store.move(t.id, "Todo", { comment: "html で簡潔に" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    // what `sb tasks redefine` does
    await w.store.updateTask(t.id, { definition: { outcome: "html の 1 枚が共有されている", acceptance: ["人が判断する: 簡潔か"], deliverableForm: "html" } }, { kind: "agent", name: "claude-code" });

    const [c] = await cases(w, t.id);

    expect(c!.gold.definition).toMatchObject({ value: { outcome: "html の 1 枚が共有されている" } });
    expect(c!.gold.routing?.value).toBe("define");
  });

  it("a just-do the person took back was a define; an old split proposal counts as one task", async () => {
    const w = await world();
    const gated = await judged(w, "招待を送る", { route: "just-do", routeReason: "明確" });
    expect((await w.store.getTask(gated.id))!.state.name).toBe("Todo");
    await w.store.undo(w.org.id);
    // The history an earlier triage left when it proposed a split.
    const split = await judged(w, "大きな仕事", {});
    const old = (await w.store.listEvents(split.id)).findLast((e) => e.body.startsWith("重要度: "))!;
    await w.store.comment(split.id, `${old.body}\n分割の案(本人が go したら、この親の子として起票する):`, old.actor);
    await w.store.act(split.id, "go");

    expect((await cases(w, gated.id))[0]!.gold.routing).toMatchObject({ value: "define" });
    const [s] = await cases(w, split.id);
    expect(s!.triage.size).toBe("single");
    expect(s!.gold.size).toMatchObject({ value: "single" });
  });

  it("the person's model and effort lines are the answer for the pane", async () => {
    const w = await world();
    const t = await judged(w, "runner を直す", { work: "implementation", model: "opus", effort: "high" });
    await w.store.comment(t.id, "pane のモデル: sonnet");
    await w.store.comment(t.id, "pane の effort: low");

    const [c] = await cases(w, t.id);

    expect(c!.triage).toMatchObject({ model: "opus", effort: "high" });
    expect(c!.gold.model).toMatchObject({ value: "sonnet" });
    expect(c!.gold.effort).toMatchObject({ value: "low" });
  });

  it("leaves out judgements outside the period", async () => {
    const w = await world();
    const t = await judged(w, "古いタスク", {});
    const task = (await w.store.getTask(t.id))!;
    expect(casesOf(task, await w.store.listEvents(t.id), "2026-12-01", "2027-01-01")).toEqual([]);
  });
});
