import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
const start = async () => {
  h = await open(async (store) => (s = await seed(store)));
  return h.page;
};
const stateOf = async (identifier: string) => (await h.store.getTask(identifier))!.state.name;
const tid = (id: string) => `[data-testid="${id}"]`;
const current = () => h.page.locator(tid("current"));
const currentRef = () => current().locator(tid("ref")).textContent();
const card = (key: string) => h.page.locator(`${tid("card")}[data-key="${key}"]`);
const go = (v: "board" | "initiatives" | "pulse" | "queue") => h.page.locator(tid(`nav-${v}`)).click();

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("Inbox", () => {
  it("URLs in the background open in a new tab, once the background is opened", async () => {
    const page = await start();
    await expect.poll(currentRef).toContain(s.ask);
    const drive = "https://drive.google.com/drive/folders/1H9TUAXfe8LsXd7QA_lCdUnBQjPJbFBH7";
    const t = await h.store.createTask(s.orgId, {
      title: "KR2 のデータソース参照先を書く", priority: 1, dueDate: new Date().toISOString().slice(0, 10),
      description: `${"背景".repeat(130)} 地域別の資料(Drive: ${drive})は別のデータソースから作られている。`,
      definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" }, attachments: [{ url: "https://example.com/b", title: "b" }],
    });
    await expect.poll(() => page.locator(tid("remaining")).textContent()).toContain("あと 5 件");
    await page.keyboard.press("a");
    await expect.poll(currentRef).toContain(t.identifier);

    await current().getByRole("button", { name: /^背景/ }).click();
    const link = current().locator(`${tid("background")} ${tid("text-link")}`);
    expect(await link.getAttribute("href")).toBe(drive);
    expect(await link.getAttribute("target")).toBe("_blank");
  });

  it("shows one item at a time, asks first", async () => {
    const page = await start();

    await expect.poll(() => current().count()).toBe(1);
    expect(await currentRef()).toContain(s.ask);
    expect(await page.locator(tid("remaining")).textContent()).toContain("あと 4 件");
    // the list on the left has one row per item, the current one first
    await expect.poll(() => page.locator(tid("inbox-row")).count()).toBe(4);
    expect(await page.locator(tid("inbox-row")).first().textContent()).toContain(s.ask);
  });

  it("a new urgent item does not replace the one you are looking at; it comes right after it", async () => {
    const page = await start();
    await expect.poll(currentRef).toContain(s.ask);

    const urgent = await h.store.createTask(s.orgId, {
      title: "取締役会の資料のレビュー対応", priority: 1, dueDate: new Date().toISOString().slice(0, 10),
      definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" }, attachments: [{ url: "https://example.com/b", title: "b" }],
    });
    expect((await h.store.nextInboxItem(s.orgId))!.task.id).toBe(urgent.id);
    await expect.poll(() => page.locator(tid("remaining")).textContent()).toContain("あと 5 件");
    expect(await currentRef()).toContain(s.ask);

    await page.keyboard.press("a");
    await expect.poll(currentRef).toContain(urgent.identifier);
  });

  it("↵ advances the current item and changes the ledger; z puts it back", async () => {
    const page = await start();
    await current().waitFor();
    await page.keyboard.press("a"); // the ask is a question: answer it with "a"
    await expect.poll(async () => (await h.store.getTask(s.ask))!.asks[0]!.status).toBe("answered");
    await expect.poll(currentRef).toContain(s.def1);

    await page.keyboard.press("Enter"); // approve the definition
    await expect.poll(() => stateOf(s.def1)).toBe("Todo");
    await expect.poll(currentRef).toContain(s.def2);

    await page.keyboard.press("Enter"); // approve the next definition
    await expect.poll(() => stateOf(s.def2)).toBe("Todo");
    await expect.poll(currentRef).toContain(s.review);
    expect(await page.locator(tid("done-line")).count()).toBe(3);

    await page.keyboard.press("z");
    await expect.poll(() => stateOf(s.def2)).toBe("Triage");
    await expect.poll(currentRef).toContain(s.def2);
  });

  it("the go button approves the current item (with its comment)", async () => {
    const page = await start();
    await current().waitFor();
    // the ask and the two definitions go to the end; the review output is next
    for (const next of [s.def1, s.def2, s.review]) {
      await page.keyboard.press("l");
      await expect.poll(currentRef).toContain(next);
    }

    await current().getByRole("textbox", { name: "コメント" }).fill("表を 3 列にして");
    await current().locator(tid("go")).click();

    await expect.poll(() => stateOf(s.review)).toBe("In Progress");
    const fb = (await h.store.listEvents((await h.store.getTask(s.review))!.id)).find((e) => e.type === "feedback");
    expect(fb?.body).toBe("表を 3 列にして");
  });

  it("l keeps the item at the end of the list; your comment on it lifts the mark", async () => {
    const page = await start();
    await expect.poll(currentRef).toContain(s.ask);
    const last = () => page.locator(tid("inbox-row")).last().textContent();

    await page.keyboard.press("l");

    await expect.poll(last).toContain(s.ask);
    expect(await last()).toContain("後回し");
    await h.store.comment((await h.store.getTask(s.ask))!.id, "見た");
    await expect.poll(() => page.locator(tid("inbox-row"), { hasText: s.ask }).textContent()).not.toContain("後回し");
  });

  it("d marks the current item as already done", async () => {
    const page = await start();
    await current().waitFor();
    await page.keyboard.press("d");
    await expect.poll(() => stateOf(s.ask)).toBe("Done");
    await expect.poll(currentRef).toContain(s.def1);
  });

  it("sends the compose box to the Chief of Staff (POST /api/messages)", async () => {
    const page = await start();
    await current().waitFor();

    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("EX-1 どうなってる?");
    await box.press("Meta+Enter");

    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).map((m) => m.body)).toEqual(["EX-1 どうなってる?"]);
    await expect.poll(() => page.locator(tid("you-line")).last().textContent()).toContain("EX-1 どうなってる?");
  });

  it("shows the Chief of Staff's reply in the conversation, keeps it after a reload, and opens the task it points to", async () => {
    const page = await start();
    await current().waitFor();
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill(`${s.def2} どうなってる?`);
    await box.press("Meta+Enter");
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);

    await h.store.addOrgMessage(s.orgId, { author: "chief-of-staff", body: "定義の下書きを待っています", refs: [s.def2] });

    const reply = page.locator(tid("chief-of-staff-line"), { hasText: "定義の下書きを待っています" });
    await reply.waitFor();
    await page.reload();
    await reply.waitFor();
    expect(await page.locator(tid("you-line"), { hasText: `${s.def2} どうなってる?` }).count()).toBe(1);
    await reply.locator(tid("task-ref"), { hasText: s.def2 }).click();
    await expect.poll(() => page.locator(tid("chat-card")).textContent()).toContain(s.def2);
  });

  it("a send waiting for permission reads as its destination and text, line by line", async () => {
    h = await open(async (store) => {
      s = await seed(store);
      await store.act((await store.getTask(s.ask))!.id, "go", { option: 0 });
      const t = await store.createTask(s.orgId, {
        title: "送信の許可を待つタスク", project: "example-hub", delegate: "codex", state: "Todo", priority: 1,
        attachments: [{ url: "https://example.com/p", title: "p" }],
        definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" },
      });
      await store.claimTask(t.id, { agent: "codex" });
      await store.openAsk(t.id, { agent: "codex", kind: "permission", payload: { tool_name: "mcp__claude_ai_Slack__slack_send_message", tool_input: { channel_id: "C0DEST", message: "一行目\n二行目" } } });
    });
    await expect.poll(() => current().innerText()).toContain("channel_id: C0DEST\nmessage:\n  一行目\n  二行目");
  });

  it("↵ allows a permission ask (it has no options)", async () => {
    let id = "";
    h = await open(async (store) => {
      s = await seed(store);
      await store.act((await store.getTask(s.ask))!.id, "go", { option: 0 });
      const t = await store.createTask(s.orgId, {
        title: "許可を待つタスク", project: "example-hub", delegate: "codex", state: "Todo", priority: 1,
        attachments: [{ url: "https://example.com/p", title: "p" }],
        definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" },
      });
      await store.claimTask(t.id, { agent: "codex" });
      await store.openAsk(t.id, { agent: "codex", kind: "permission", payload: { tool_name: "mcp__cua_repl__js", tool_input: { code: "await cua.getState();" } } });
      id = t.identifier;
    });
    const page = h.page;
    await expect.poll(currentRef).toContain(id);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await h.store.getTask(id))!.asks[0]!.status).toBe("allowed");
  });
});

describe("agent text is shown as text", () => {
  it("does not interpret HTML in titles or links", async () => {
    const page = await start();
    await h.store.createTask(s.orgId, { title: '<img src=x onerror="window.__xss=1">悪い題', attachments: [{ url: "javascript:alert(1)", title: "<b>src</b>" }] });
    await go("board");

    const c = page.locator(tid("card"), { hasText: "悪い題" });
    await c.waitFor();
    expect(await c.locator(tid("card-title")).textContent()).toBe('<img src=x onerror="window.__xss=1">悪い題');
    await c.click();
    const src = page.locator(tid("detail")).locator(tid("source"));
    expect(await src.getAttribute("href")).toBe("#");
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });
});

describe("Initiatives", () => {
  const row = (name: string) => h.page.locator(tid("initiative-row")).filter({ hasText: name });
  const depth = (name: string) => row(name).getAttribute("data-depth");

  it("lists them as a tree, and moves one under another parent from the list", async () => {
    const page = await start();
    const top = await h.store.createInitiative(s.orgId, { name: "社内の仕組み" });
    const child = await h.store.createInitiative(s.orgId, { name: "経費の自動化" });
    await go("initiatives");
    await expect.poll(() => page.locator(tid("initiative-row")).count()).toBe((await h.store.listInitiatives(s.orgId)).length);
    expect(await depth("経費の自動化")).toBe("0");

    await page.locator(`${tid("parent-menu")}[data-key="${child.key}"]`).click();
    await page.getByRole("menuitem", { name: "社内の仕組み の下へ" }).click();

    await expect.poll(async () => (await h.store.getInitiative(s.orgId, child.key))!.parentKey).toBe(top.key);
    await expect.poll(() => depth("経費の自動化")).toBe("1");
    // imported ones are placed by their source
    expect(await page.locator(`${tid("parent-menu")}[data-key="example-company/KR1-1"]`).count()).toBe(0);
  });

  it("creates one, then writes an update on its page", async () => {
    const page = await start();
    await go("initiatives");
    await page.locator(tid("initiative-add")).click();
    await page.locator(tid("initiative-form")).getByLabel("名前").fill("返信を速くする");
    await page.locator(tid("initiative-save")).click();
    await row("返信を速くする").getByText("返信を速くする").click();

    await page.locator(tid("update-add")).click();
    await page.locator(`${tid("update-form")} textarea`).fill("順調です");
    await page.locator(tid("update-save")).click();

    await expect.poll(() => page.locator(tid("update")).textContent()).toContain("順調です");
    expect((await h.store.listInitiativeUpdates(s.orgId)).map((u) => [u.health, u.body])).toEqual([["onTrack", "順調です"]]);
  });

  it("filters the board to one initiative", async () => {
    const page = await start();
    await go("board");
    const all = await page.locator(tid("card")).count();
    await page.getByRole("combobox", { name: "Initiative" }).click();
    await page.getByRole("option", { name: "定型作業にかかる時間を 30% 減らす" }).click();
    await expect.poll(() => page.locator(tid("card")).count()).toBe(1);
    expect(all).toBeGreaterThan(1);
  });
});

describe("weekly report and Pulse", () => {
  const CHIEF_OF_STAFF = { kind: "agent", name: "chief-of-staff" } as const;
  const drafts = async () => {
    await h.store.draftInitiativeUpdate(s.orgId, "example-company/KR1-1", { health: "onTrack", body: "事例集が進んだ" }, CHIEF_OF_STAFF);
    await h.store.draftInitiativeUpdate(s.orgId, "example-company/KR1-2", { health: "atRisk", body: "データがまだ" }, CHIEF_OF_STAFF);
    await h.store.draftInitiativeUpdate(s.orgId, "example-company/KR2-1", { health: "offTrack", body: "試行が止まった" }, CHIEF_OF_STAFF);
  };

  it("brings the week's drafts as one item: correct one, reject one, approve the rest together", async () => {
    const page = await start();
    await drafts();
    const rejected = (await h.store.listInitiativeDrafts(s.orgId)).find((d) => d.initiativeKey === "example-company/KR2-1")!.id;
    await expect.poll(() => page.locator(tid("report-row")).count()).toBe(1);
    await page.locator(tid("report-row")).click();
    const draft = (key: string) => page.locator(`${tid("report")} ${tid("draft")}[data-initiative="${key}"]`);
    await expect.poll(() => page.locator(tid("draft")).count()).toBe(3);

    await draft("example-company/KR1-2").locator(tid("draft-edit")).click();
    await draft("example-company/KR1-2").locator("textarea").fill("データは来週そろう");
    await draft("example-company/KR1-2").locator(tid("update-save")).click();
    await expect.poll(() => page.locator(tid("draft")).count()).toBe(2);
    await draft("example-company/KR2-1").getByRole("textbox", { name: "棄却の理由" }).fill("数字が無い");
    await draft("example-company/KR2-1").locator(tid("draft-reject")).click();
    await expect.poll(() => page.locator(tid("draft")).count()).toBe(1);
    await page.locator(tid("report-approve-all")).click();
    await expect.poll(() => page.locator(tid("report-row")).count()).toBe(0);

    expect((await h.store.listInitiativeUpdates(s.orgId)).map((u) => u.body).sort()).toEqual(["データは来週そろう", "事例集が進んだ"]);
    expect((await h.store.getInitiativeUpdate(rejected))!.comment).toBe("数字が無い");
  });

  it("Pulse shows the week's numbers, each initiative's latest health, and the reports newest first", async () => {
    const page = await start();
    await h.store.postInitiativeUpdate(s.orgId, "example-company/KR1-1", { health: "atRisk", body: "古い方" }, CHIEF_OF_STAFF);
    await h.store.postInitiativeUpdate(s.orgId, "example-company/KR1-2", { health: "onTrack", body: "新しい方" }, CHIEF_OF_STAFF);
    await go("pulse");
    await expect.poll(() => page.locator(tid("stat-done")).textContent()).toContain("2");
    await expect.poll(() => page.locator(tid("update")).count()).toBe(2);
    expect(await page.locator(tid("update")).first().textContent()).toContain("新しい方");
    expect(await page.locator(tid("health-row")).first().textContent()).toContain("At risk");
    expect(await page.locator(tid("completions")).getAttribute("aria-label")).toContain("2");
  });
});

describe("Org and help", () => {
  it("switching the org switches the board", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).waitFor();

    await page.locator(tid("org-switch")).getByRole("button").click();
    await page.getByRole("menuitem", { name: /Personal/ }).click();

    await expect.poll(() => card(s.def1).count()).toBe(0);
  });

  it("? opens the list of keys", async () => {
    const page = await start();
    await current().waitFor();
    await page.keyboard.press("?");
    await expect.poll(() => page.locator(tid("help")).isVisible()).toBe(true);
  });
});
