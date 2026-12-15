import { describe, expect, it } from "vitest";
import { createTriage, isSplitParent } from "../src/index.ts";
import { world, type World } from "./support.ts";

const KR = "example-company/KR1-1";

async function withInitiatives(w: World) {
  await w.store.importInitiatives(w.org.id, [
    { key: "example-company/O1", name: "AI ネイティブな会社にする" },
    { key: KR, name: "利用者の 80% が毎週 agent に仕事を任せる" },
  ]);
}

function judges(w: World, title: string, verdict: unknown) {
  w.fakes.reply("claude", "-p", { contains: title, stdout: JSON.stringify({ type: "result", session_id: "t", result: JSON.stringify(verdict) }) });
}

const triage = (w: World) => createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` }).draft();
const history = async (w: World, id: string) => (await w.store.listEvents(id)).map((e) => e.body).join("\n");
const inbox = async (w: World) => (await w.store.inboxQueue(w.org.id)).map((i) => i.task.title);

const DEF = { outcome: "比較表が共有されている", agentChecks: ["表に 3 社が並ぶ"], humanChecks: ["比較の軸が妥当か"], deliverableForm: "Google Sheets" };
const verdict = (extra: Record<string, unknown> = {}) => ({ size: "single", initiative: null, definition: DEF, priority: 3, highBecause: null, work: "other", reason: "チーム内", ...extra });

describe("triage: shaping a task around the Initiatives and the agent's reach", () => {
  it("links the task to the Key Result it moves, and says so in the history", async () => {
    const w = await world();
    await withInitiatives(w);
    const t = await w.store.createTask(w.org.id, { title: "agent 利用の週次集計" });
    judges(w, "週次集計", verdict({ initiative: KR, priority: 2, reason: "KR1-1 の進み具合が分かる" }));

    await triage(w);

    expect((await w.store.getTask(t.id))!).toMatchObject({ initiative: KR, priority: 2 });
    expect(await history(w, t.id)).toContain(KR);
  });

  it("ignores a goal that is not one of the org's Key Results and records the task as a chore", async () => {
    const w = await world();
    await withInitiatives(w);
    const t = await w.store.createTask(w.org.id, { title: "でっちあげの Initiative" });
    judges(w, "でっちあげ", verdict({ initiative: "made/up" }));

    await triage(w);

    expect((await w.store.getTask(t.id))!.initiative).toBeNull();
    expect(await history(w, t.id)).toContain("Initiative なし(雑務)");
  });

  it("keeps a chore at Medium when it is High without a near due date or someone outside waiting", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "経費の申請" });
    judges(w, "経費の申請", verdict({ priority: 2, reason: "早めに" }));

    await triage(w);

    expect((await w.store.getTask(t.id))!.priority).toBe(3);
    expect(await history(w, t.id)).toMatch(/Medium.*Initiative なし/);
  });

  it("lets a chore stay High when an executive or someone outside is waiting", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "役員からの日程の問い合わせ" });
    judges(w, "役員から", verdict({ priority: 2, highBecause: "outside", reason: "役員が返事を待っている" }));

    await triage(w);

    expect((await w.store.getTask(t.id))!.priority).toBe(2);
  });

  it("writes acceptance as lines the agent checks and lines the person judges, after what it needs to start", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "取引先への返信" });
    judges(w, "取引先への返信", verdict({ definition: { ...DEF, startsWhen: "先方から見積もりが届いている" } }));

    await triage(w);

    expect((await w.store.getTask(t.id))!.definition!.acceptance).toEqual([
      "始められる条件: 先方から見積もりが届いている",
      "agent が確かめる: 表に 3 社が並ぶ",
      "人が判断する: 比較の軸が妥当か",
    ]);
  });

  it("records Opus for implementation and Sonnet for everything else as the pane's model", async () => {
    const w = await world();
    const impl = await w.store.createTask(w.org.id, { title: "runner の不具合を直す" });
    const chore = await w.store.createTask(w.org.id, { title: "議事録の共有" });
    judges(w, "runner の不具合", verdict({ work: "implementation" }));
    judges(w, "議事録の共有", verdict({ work: "other", priority: 1, highBecause: "due" }));

    await triage(w);

    expect(await history(w, impl.id)).toMatch(/pane のモデル: opus — 実装/);
    expect(await history(w, chore.id)).toMatch(/pane のモデル: sonnet/);
  });

  it("records the model and effort triage chose for the pane, never Fable, and no effort line when none is given", async () => {
    const w = await world();
    const small = await w.store.createTask(w.org.id, { title: "設定の 1 行を直す" });
    const odd = await w.store.createTask(w.org.id, { title: "戦略メモ" });
    judges(w, "設定の 1 行", verdict({ work: "implementation", model: "sonnet", effort: "low" }));
    judges(w, "戦略メモ", verdict({ work: "complex-doc", model: "fable", effort: "max" }));

    await triage(w);

    expect(await history(w, small.id)).toMatch(/pane のモデル: sonnet — 実装\npane の effort: low — 実装/);
    expect(await history(w, odd.id)).toMatch(/pane のモデル: opus — 複雑な資料の作成/);
    expect(await history(w, odd.id)).not.toContain("pane の effort");
  });

  it("runs a chore of a recurring kind at once, without the person's approval and without waiting for a bundle", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "Drive の共有リクエストを承認", attachments: [{ url: "https://example.slack.com/archives/C1/p1", title: "Slack" }] });
    judges(w, "Drive の共有", verdict({ size: "batch", batchKind: "共有の承認", route: "define" }));

    await triage(w);

    expect((await w.store.getTask(t.id))!).toMatchObject({ state: { name: "Todo" }, labels: ["chore:共有の承認"] });
    expect(await history(w, t.id)).toMatch(/雑務\(共有の承認\)なので.*実行まで進める/);
    expect(await inbox(w)).toEqual([]);
  });

  it("runs an urgent chore and a Low one at once too", async () => {
    const w = await world();
    const src = [{ url: "https://example.slack.com/archives/C1/p2", title: "Slack" }];
    const urgent = await w.store.createTask(w.org.id, { title: "今日締切の承認", attachments: src });
    const low = await w.store.createTask(w.org.id, { title: "急がない承認", attachments: src });
    judges(w, "今日締切の承認", verdict({ size: "batch", batchKind: "申請の承認", priority: 1, highBecause: "due" }));
    judges(w, "急がない承認", verdict({ size: "batch", batchKind: "申請の承認", priority: 4 }));

    await triage(w);

    expect((await w.store.getTask(urgent.id))!.state.name).toBe("Todo");
    expect((await w.store.getTask(low.id))!.state.name).toBe("Todo");
  });

  it("leaves a chore the person would judge in three ways in Triage", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "判断の多い承認", attachments: [{ url: "https://example.slack.com/archives/C1/p3", title: "Slack" }] });
    judges(w, "判断の多い承認", verdict({ size: "batch", batchKind: "申請の承認", definition: { ...DEF, humanChecks: ["金額が妥当か", "相手が正しいか", "時期が妥当か"] } }));

    await triage(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
  });

  it("keeps a task one task even when the reply asks to split it or the person would judge three things", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "次の製品の形の設計をする" });
    const children = [{ title: "競合 3 社の比較表", ...DEF }, { title: "製品の形の案を 2 つ書く", ...DEF }];
    judges(w, "次の製品の形", verdict({ size: "split", children, definition: { ...DEF, humanChecks: ["方針が妥当か", "表現が適切か", "相手に出してよいか"] } }));

    await triage(w);

    expect((await w.store.getTask(t.id))!).toMatchObject({ labels: [], children: [] });
    expect(await history(w, t.id)).not.toContain("分割");
    expect(await w.store.listTasks(w.org.id)).toHaveLength(1);
  });

  it("does not start a parent that was split before triage stopped splitting", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "以前に分けた親", labels: ["split-parent"] });

    expect(isSplitParent((await w.store.getTask(t.id))!)).toBe(true);
  });
});
