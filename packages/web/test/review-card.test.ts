// The decision cards of the Inbox with long material: what you decide comes first, the rest is folded until you
// open it, and the buttons stay within reach.
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { MAIL_URL, OUTPUT, seedDefinition, seedPermission, seedReview, SLACK_URL } from "./seed-review.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const current = () => h.page.locator(tid("current"));
const text = () => current().innerText();
const press = (name: string | RegExp) => current().getByRole("button", { name }).click();

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

async function start(seed: (s: Store) => Promise<unknown>) {
  h = await open(seed);
  await current().waitFor();
  return h.page;
}

/** Whether the element is fully inside the window (1440x900). */
async function onScreen(selector: string): Promise<boolean> {
  const box = await current().locator(selector).first().boundingBox();
  return !!box && box.y >= 0 && box.y + box.height <= 900;
}
const fontSize = (selector: string, hasText: string) =>
  current().locator(selector).filter({ hasText }).first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));

describe("a definition to approve", () => {
  it("shows the title and the outcome, and folds the background with its source", async () => {
    await start(seedDefinition);

    expect(await current().getByRole("heading", { level: 2 }).textContent()).toBe("説明会の申し込みから当日の案内までを 1 つの手順にまとめる");
    expect(await current().locator(tid("decision")).innerText()).toContain("担当が替わっても同じように進められる状態");
    const folded = await text();
    expect(folded).toContain("背景");
    expect(folded).toContain("出典 1 件");
    expect(folded).not.toContain("締め切りは説明会の 2 週間前");
    expect(folded).not.toContain("mail.google.com");

    await press(/^背景/);

    expect(await text()).toContain("締め切りは説明会の 2 週間前");
    const link = current().locator(tid("background")).getByRole("link", { name: /Gmail/ });
    expect(await link.getAttribute("href")).toBe(MAIL_URL);
    expect(await text()).not.toContain("mail.google.com");
  });

  it("cuts a long value of the definition at two lines until you open it", async () => {
    await start(seedDefinition);
    const value = current().locator(tid("clamped")).first();
    const height = async () => (await value.boundingBox())!.height;
    const before = await height();
    expect(before).toBeLessThan(50);

    await press("全文を開く");

    await expect.poll(height).toBeGreaterThan(before);
  });
});

describe("an output to review", () => {
  it("shows where it goes and its first point, and the rest once opened", async () => {
    await start(seedReview);
    const decision = await current().locator(tid("decision")).innerText();
    expect(decision).toContain("依頼のスレッドに返信");
    expect(decision).toContain("提案: 申し込みの確認を自動の返信にする");
    expect(await text()).toContain("確認の返信を申し込みと同時に自動で送り");
    expect(await text()).not.toContain("残る心配");

    await press(/^続きを開く/);

    expect(await text()).toContain("残る心配");
  });

  it("keeps headings inside the output smaller than the card's title", async () => {
    await start(seedReview);
    await press(/^続きを開く/);

    expect(await fontSize("h1, h2, h3, h4, h5, h6", "残る心配")).toBeLessThan(await fontSize("h2", "対策案を返す"));
  });

  it("folds how it was detected, with a short link instead of the URL", async () => {
    await start(seedReview);
    expect(await text()).not.toContain("根拠:");
    expect(await text()).not.toContain("slack.com");

    await press(/^背景/);

    expect(await text()).toContain("根拠:");
    expect(await text()).not.toContain("slack.com");
    expect(await current().locator(tid("background")).getByRole("link", { name: /Slack/ }).first().getAttribute("href")).toBe(SLACK_URL);
  });

  it("starts with the title and the buttons on screen, and keeps the buttons there when opened", async () => {
    const long = `${OUTPUT}\n\n${Array.from({ length: 60 }, (_, i) => `補足の ${i} 行目です。`).join("\n\n")}`;
    await start((s) => seedReview(s, long));
    expect(await onScreen("h2")).toBe(true);
    expect(await onScreen(tid("go"))).toBe(true);

    await press(/^続きを開く/);

    expect(await onScreen(tid("go"))).toBe(true);
    expect(await onScreen('textarea')).toBe(true);
    await current().locator(tid("go")).click();
    await expect.poll(async () => (await h.store.listTasks((await h.store.getOrg("EX"))!.id))[0]!.state.name).not.toBe("In Review");
  });

  it("Enter on a fold opens it without approving; the keys still decide", async () => {
    const page = await start(seedReview);
    const state = async () => (await h.store.listTasks((await h.store.getOrg("EX"))!.id))[0]!.state.name;

    await current().getByRole("button", { name: /^背景/ }).focus();
    await page.keyboard.press("Enter");
    expect(await text()).toContain("根拠:");
    await current().getByRole("button", { name: /^続きを開く/ }).focus();
    await page.keyboard.press("Enter");
    expect(await text()).toContain("残る心配");
    expect(await state()).toBe("In Review");

    await page.keyboard.press("d");
    await expect.poll(state).toBe("Done");
  });

  it("is folded again when you come back to the card", async () => {
    const page = await start(async (s) => {
      await seedReview(s);
      await seedDefinition(s);
    });
    await press(/^続きを開く/);
    await press(/^背景/);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());

    await page.keyboard.press("l");
    await expect.poll(text).toContain("担当が替わっても");
    expect(await text()).not.toContain("締め切りは説明会の 2 週間前");
    await page.keyboard.press("l");
    await expect.poll(text).toContain("依頼のスレッドに返信");

    expect(await text()).not.toContain("残る心配");
    expect(await text()).not.toContain("根拠:");
  });
});

describe("a long card in the conversation", () => {
  it("keeps its buttons on screen too", async () => {
    const long = `${OUTPUT}\n\n${Array.from({ length: 60 }, (_, i) => `補足の ${i} 行目です。`).join("\n\n")}`;
    const page = await start((s) => seedReview(s, long));
    await page.locator(tid("inbox-row")).first().click();
    const card = page.locator(`${tid("chat")} ${tid("chat-card")}`);
    await card.getByRole("button", { name: /^続きを開く/ }).click();

    await expect.poll(async () => {
      const box = await card.locator(tid("go")).boundingBox();
      return !!box && box.y >= 0 && box.y + box.height <= 900;
    }).toBe(true);
  });
});

describe("a permission ask", () => {
  it("shows the destination and the whole text without opening anything, with the buttons on screen", async () => {
    await start(seedPermission);

    expect(await text()).toContain("channel_id: C0123456789");
    expect(await text()).toContain("14 行目");
    expect(await text()).not.toContain("締め切りは説明会の 2 週間前");
    expect(await onScreen(tid("go"))).toBe(true);
  });
});

describe("a task from before triage stopped splitting", () => {
  it("names the parent as a parent, and shows no draft of children", async () => {
    await start(async (s) => {
      const org = await s.createOrg({ key: "EX", name: "Example" });
      const parent = await s.createTask(org.id, { title: "親の仕事", state: "Backlog" });
      const def = { outcome: "一覧がある", acceptance: ["全件がある"], deliverableForm: "表 1 つ" };
      const t = await s.createTask(org.id, { title: "子の仕事", parentId: parent.id, labels: ["split-proposed"], definition: def });
      await s.comment(t.id, "分割の案(本人が go したら、この親の子として起票する):\n- 下書き", { kind: "system", name: "triage" });
    });

    expect(await text()).toContain("EX-1 の子タスク");
    await press("経緯を開く");

    await h.page.getByText("このタスクの経緯").waitFor();
    expect(await h.page.getByText("分割の子の案").count()).toBe(0);
  });
});

describe("the weekly report", () => {
  it("folds a long draft until you open it", async () => {
    h = await open(async (s) => {
      const org = await s.createOrg({ key: "EX", name: "Example" });
      const i = await s.createInitiative(org.id, { name: "返信を速くする" });
      const body = ["今週は 2 件が完了しました。", "", "## 残り", ...Array.from({ length: 12 }, (_, n) => `- 残りの項目 ${n}`)].join("\n");
      await s.draftInitiativeUpdate(org.id, i.key, { health: "onTrack", body }, { kind: "agent", name: "chief-of-staff" });
    });
    const report = h.page.locator(tid("report"));
    await report.waitFor();
    expect(await report.innerText()).toContain("今週は 2 件が完了しました。");
    expect(await report.innerText()).not.toContain("残りの項目 11");

    await report.getByRole("button", { name: /^続きを開く/ }).click();

    expect(await report.innerText()).toContain("残りの項目 11");
  });
});
