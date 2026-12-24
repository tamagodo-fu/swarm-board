import { describe, expect, it } from "vitest";
import { createTriage } from "../src/index.ts";
import { DEF, world, type World } from "./support.ts";

const DRAFT = { outcome: "取締役会の資料に指摘が反映されている", acceptance: ["指摘 5 件すべてに対応がある"], deliverableForm: "Google Slides の更新版" };

/** The fake claude answers a triage call that mentions `title` with this verdict. */
function judges(w: World, title: string, verdict: unknown) {
  w.fakes.reply("claude", "-p", {
    contains: title,
    stdout: JSON.stringify({ type: "result", session_id: "t-1", result: JSON.stringify(verdict) }),
  });
}

function triageFor(w: World, extra: Partial<Parameters<typeof createTriage>[0]> = {}) {
  const alerts: string[] = [];
  const triage = createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, onAlert: (m) => alerts.push(m), ...extra });
  return { triage, alerts };
}

const titles = async (w: World) => (await w.store.inboxQueue(w.org.id)).map((i) => i.task.title);

describe("triage: drafting the definition and judging importance", () => {
  it("drafts the definition of a task nobody defined, gives it a priority, and puts it in the Inbox", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "取締役会の資料のレビュー対応", dueDate: "2026-11-24" });
    expect(await titles(w)).toEqual([]);
    judges(w, "取締役会の資料", { definition: DRAFT, priority: 1, highBecause: "due", reason: "取締役会に出る資料で、期限が今日" });

    await triageFor(w).triage.draft();

    const after = (await w.store.getTask(t.id))!;
    expect(after).toMatchObject({ drafting: false, definition: DRAFT, priority: 1, state: { name: "Triage" } });
    expect(await titles(w)).toEqual(["取締役会の資料のレビュー対応"]);
    const comments = (await w.store.listEvents(t.id)).filter((e) => e.type === "comment").map((e) => e.body);
    expect(comments.join("\n")).toContain("取締役会に出る資料で、期限が今日");
  });

  it("does not ask about Low tasks: they go to Backlog with the reason in the history", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "社内 wiki の誤字を直す" });
    judges(w, "誤字", { definition: DRAFT, priority: 4, reason: "やらなくても誰も困らない" });

    const [judged] = await triageFor(w).triage.draft();

    expect(judged).toMatchObject({ priority: 4, backlog: true });
    expect((await w.store.getTask(t.id))!.state.name).toBe("Backlog");
    expect(await titles(w)).toEqual([]);
    const bodies = (await w.store.listEvents(t.id)).map((e) => e.body).join("\n");
    expect(bodies).toContain("やらなくても誰も困らない");
  });

  it("rescore: judges every Triage task without a priority once, including ones already drafted", async () => {
    const w = await world();
    const drafted = await w.store.createTask(w.org.id, { title: "企画チームの OKR の再レビュー", definition: DEF, attachments: [{ url: "https://x", title: "x" }] });
    const scored = await w.store.createTask(w.org.id, { title: "already scored", definition: DEF, priority: 3 });
    judges(w, "企画チーム", { definition: null, priority: 2, highBecause: "outside", reason: "部門長が見る OKR" });

    const judged = await triageFor(w).triage.rescore();

    expect(judged.map((j) => j.task)).toEqual([drafted.identifier]);
    expect((await w.store.getTask(drafted.id))!).toMatchObject({ priority: 2, definition: DEF });
    expect((await w.store.getTask(scored.id))!.priority).toBe(3);
    expect(w.fakes.calls("claude").some((c) => c.args.join(" ").includes("already scored"))).toBe(false);
  });

  it("a proposal task left drafting goes back to the person: no model redrafts it, so nobody else would", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "週次の提案", definition: DEF });
    await w.store.act(t.id, "go", { comment: "直して" });
    await w.store.updateTask(t.id, { labels: ["learning-review"] });

    await triageFor(w).triage.draft();

    expect((await w.store.getTask(t.id))!).toMatchObject({ drafting: false, definition: DEF, state: { name: "Triage" } });
    expect(await titles(w)).toEqual(["週次の提案"]);
    expect(w.fakes.calls("claude")).toEqual([]);
  });

  it("a failed draft becomes an alert, leaves the task drafting, and the next task still gets done", async () => {
    const w = await world();
    const bad = await w.store.createTask(w.org.id, { title: "壊れた返事" });
    const good = await w.store.createTask(w.org.id, { title: "開発チームの OKR の再レビュー" });
    judges(w, "壊れた返事", { definition: DRAFT, priority: 9, reason: "?" });
    judges(w, "開発チーム", { definition: DRAFT, priority: 2, highBecause: "outside", reason: "部門長が見る" });
    const { triage, alerts } = triageFor(w);

    await triage.draft();

    expect((await w.store.getTask(bad.id))!).toMatchObject({ drafting: true, priority: 0 });
    expect((await w.store.getTask(good.id))!).toMatchObject({ drafting: false, priority: 2 });
    expect(alerts.join("\n")).toContain(bad.identifier);
  });

  it("also judges Triage tasks that came in with a definition but no priority", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "定義つきで来たタスク", definition: DEF });
    judges(w, "定義つきで来た", { definition: null, priority: 3, reason: "チーム内" });

    await triageFor(w).triage.draft();

    expect((await w.store.getTask(t.id))!).toMatchObject({ priority: 3, definition: DEF });
  });

  it("drafts the task due soonest first, then the newest (old leftovers wait)", async () => {
    const w = await world();
    await w.store.createTask(w.org.id, { title: "old leftover" });
    await w.store.createTask(w.org.id, { title: "new request" });
    await w.store.createTask(w.org.id, { title: "board deck", dueDate: "2026-11-24" });
    for (const t of ["old leftover", "new request", "board deck"]) judges(w, t, { definition: DRAFT, priority: 3, reason: "r" });

    const judged = await triageFor(w, { perTick: 2 }).triage.draft();

    expect(judged.map((j) => j.task)).toEqual(["EX-3", "EX-2"]);
  });

  it("leaves the weekly decisions proposal alone (the person always sees it)", async () => {
    const w = await world();
    await w.store.createTask(w.org.id, { title: "今週の decisions 候補(3 件)", labels: ["decisions-proposal"], definition: DEF, attachments: [{ url: "https://e.com", title: "e" }] });

    expect(await triageFor(w).triage.draft()).toEqual([]);
    expect(await triageFor(w).triage.rescore()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(0);
  });

  it("drafts only a few tasks per tick", async () => {
    const w = await world();
    for (const n of [1, 2, 3, 4]) await w.store.createTask(w.org.id, { title: `chore ${n}` });
    judges(w, "chore", { definition: DRAFT, priority: 3, reason: "チーム内" });

    const judged = await triageFor(w, { perTick: 2 }).triage.draft();

    expect(judged).toHaveLength(2);
    expect(w.fakes.calls("claude")).toHaveLength(2);
  });

  it("does not overwrite a task the human changed while it was being judged", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "途中で本人が触る" });
    judges(w, "途中で本人が触る", { definition: DRAFT, priority: 4, reason: "r" });
    const humanEdits = async () => {
      await w.store.updateTask(t.id, { definition: DEF, priority: 2 });
      return null;
    };

    await triageFor(w, { rulesSearch: humanEdits }).triage.draft();

    expect((await w.store.getTask(t.id))!).toMatchObject({ state: { name: "Triage" }, priority: 2, definition: DEF });
  });

  it("runs claude -p with no tools and no MCP, and refuses an ANTHROPIC_API_KEY", async () => {
    const w = await world();
    await w.store.createTask(w.org.id, { title: "x" });
    judges(w, "x", { definition: DRAFT, priority: 3, reason: "r" });

    await triageFor(w).triage.draft();
    const args = w.fakes.calls("claude")[0]!.args;
    expect(args).toEqual(expect.arrayContaining(["--restricted", "--tools", "", "--strict-mcp-config"]));
    expect(args).not.toContain("--allowedTools");

    const { triage, alerts } = triageFor(w, { env: { ...w.fakes.env, ANTHROPIC_API_KEY: "sk-test" } });
    await w.store.createTask(w.org.id, { title: "y" });
    await triage.draft();
    expect(w.fakes.calls("claude")).toHaveLength(1);
    expect(alerts.join("\n")).toContain("ANTHROPIC_API_KEY");
  });

  it("gives the model the person's related decision rules when there are any", async () => {
    const w = await world();
    await w.store.createTask(w.org.id, { title: "x" });
    judges(w, "x", { definition: DRAFT, priority: 3, reason: "r" });

    await triageFor(w, { rulesSearch: async () => "取締役会向けは常に Urgent" }).triage.draft();

    expect(w.fakes.calls("claude")[0]!.args.at(-1)).toContain("取締役会向けは常に Urgent");
  });
});
