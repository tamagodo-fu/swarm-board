import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { ATT, backends } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

/** A task the person sent back with `fb` (a feedback event in the decision history). */
async function withFeedback(s: Store, orgId: string, project: string, title: string, fb: string) {
  const t = await s.createTask(orgId, { title, project, state: "Todo", definition: DEF, attachments: ATT });
  await s.claimTask(t.id, { agent: "claude-code" });
  await s.submitForReview(t.id, "claude-code", { output: { body: "draft" } });
  return s.act(t.id, "go", { comment: fb });
}

describe("searchRules on an existing SQLite file", () => {
  it("indexes the rules and history already in the file when it is first opened with search", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { openSqliteStore } = await import("../src/index.ts");
    const Database = (await import("better-sqlite3")).default;
    const path = join(mkdtempSync(join(tmpdir(), "sb-search-")), "board.db");
    const s1 = await openSqliteStore(path);
    const org = await s1.createOrg({ key: "EX", name: "Example" });
    await s1.addHandoff(org.id, { project: "web", text: "宛先は本人に確認する" });
    await s1.close();
    // As if the file came from before search existed.
    const raw = new Database(path);
    raw.exec("DROP TABLE events_fts; DROP TABLE handoffs_fts; DROP TRIGGER IF EXISTS handoffs_fts_ai");
    raw.close();

    const s2 = await openSqliteStore(path);
    expect((await s2.searchRules(org.id, "宛先の確認")).map((h) => h.text)).toEqual(["宛先は本人に確認する"]);
    await s2.close();
  });
});

describe.each(backends)("searchRules ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("puts the related decision rules and decision history first, in Japanese", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    await s.addHandoff(org.id, { project: "web", text: "Slack に送る前は、宛先と本文を本人に確認する" });
    await s.addHandoff(org.id, { project: "web", text: "権限はグループに足し、個別に付与しない" });
    await s.addHandoff(org.id, { project: "web", text: "議事録は当日中に共有する" });
    const t = await withFeedback(s, org.id, "web", "法務への返信", "送る前に宛先をもう一度確認して");
    await withFeedback(s, org.id, "web", "資料の更新", "グラフの色は青で統一");

    const hits = await s.searchRules(org.id, "送る前の宛先の確認");
    expect(hits.slice(0, 2).map((h) => h.text).sort()).toEqual(["Slack に送る前は、宛先と本文を本人に確認する", "送る前に宛先をもう一度確認して"].sort());
    expect(hits.map((h) => h.text)).not.toContain("グラフの色は青で統一");
    const history = hits.find((h) => h.kind === "decision")!;
    expect(history).toMatchObject({ task: t.identifier, taskTitle: "法務への返信", project: "web", type: "feedback" });
    expect(history.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // A two-character word still finds its rule.
    expect((await s.searchRules(org.id, "権限"))[0]).toMatchObject({ kind: "rule", text: "権限はグループに足し、個別に付与しない", project: "web" });
  });

  it_("keeps to the org and the project, leaves out retired rules, others' words and undone history, and honours the limit", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const other = await s.createOrg({ key: "OTH", name: "Other" });
    await s.addHandoff(other.id, { project: "web", text: "宛先は必ず確認する(別の Org)" });
    await s.addHandoff(org.id, { project: "api", text: "宛先は API のログで確認する" });
    const old = await s.addHandoff(org.id, { project: "web", text: "宛先は古いやり方で確認する" });
    await s.retireHandoff(old.id);
    const t = await s.createTask(org.id, { title: "x", project: "web" });
    await s.comment(t.id, "宛先の確認は agent の判断で", { kind: "agent", name: "claude-code" });
    await s.comment(t.id, "宛先の確認は トラッカーの人の意見", { kind: "human", name: "tracker" });
    await withFeedback(s, org.id, "web", "y", "宛先の確認は取り消した FB");
    await s.undo(org.id);
    for (let i = 0; i < 8; i++) await s.addHandoff(org.id, { project: "web", text: `宛先を確認する ${i}` });

    const web = await s.searchRules(org.id, "宛先を確認", { project: "web" });
    expect(web).toHaveLength(5);
    expect(web.every((h) => h.project === "web" && h.text.startsWith("宛先を確認する"))).toBe(true);
    const all = await s.searchRules(org.id, "宛先を確認", { limit: 20 });
    expect(all.map((h) => h.text)).toContain("宛先は API のログで確認する");
    for (const text of ["宛先は必ず確認する(別の Org)", "宛先は古いやり方で確認する", "宛先の確認は agent の判断で", "宛先の確認は トラッカーの人の意見", "宛先の確認は取り消した FB"]) {
      expect(all.map((h) => h.text)).not.toContain(text);
    }
    expect(await s.searchRules(org.id, "  ")).toEqual([]);
  });
});
