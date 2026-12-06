// A task the Chief of Staff's reply talks about gets the same decision card as the one-at-a-time flow, in the
// conversation: you decide there, and the card turns into what happened.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
/** A review waiting behind the others, whose output goes nowhere outside: approving it is Done at once. */
let pushed: string;
const tid = (id: string) => `[data-testid="${id}"]`;

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

async function cutIn(say: string) {
  h = await open(async (store) => {
    s = await seed(store);
    const t = await store.createTask(s.orgId, {
      title: "配布の段取りをまとめる", project: "example-hub", initiative: "example-company/KR1-1", delegate: "claude-code", priority: 4, state: "Todo",
      attachments: [{ url: "https://example.com/1", title: "依頼" }], definition: { outcome: "段取りが決まる", acceptance: ["順番がある"], deliverableForm: "Markdown 1 枚" },
    });
    await store.claimTask(t.id, { agent: "claude-code" });
    await store.submitForReview(t.id, "claude-code", { output: { body: "段取りの案です。" } });
    pushed = t.identifier;
  });
  const page = h.page;
  await page.locator(tid("current")).waitFor();
  const box = page.getByRole("textbox", { name: "メッセージ" });
  await box.fill(say);
  await box.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);
  await h.store.addOrgMessage(s.orgId, { author: "chief-of-staff", body: "判断のカードを下に出します", refs: [pushed] });
  return page;
}
const card = () => h.page.locator(`${tid("chat")} ${tid("chat-card")}`);

describe("decision card in the conversation", () => {
  it("approves from the card: the ledger is Done and the card turns into the result", async () => {
    const page = await cutIn("配布の段取りの件を見せて");
    await card().filter({ hasText: pushed }).waitFor();
    await card().getByText("段取りの案です。").waitFor();
    await card().getByRole("textbox", { name: "コメント" }).waitFor();

    await card().locator(tid("go")).click();

    await expect.poll(async () => (await h.store.getTask(pushed))!.state.name).toBe("Done");
    await page.locator(tid("chat-result"), { hasText: "承認しました" }).waitFor();
    expect(await card().count()).toBe(0);
  });

  it("brings the task you cut in with to the head of the flow, shown once", async () => {
    const page = await cutIn("配布の段取りのやつを優先して処理したい");

    await card().filter({ hasText: pushed }).waitFor();
    await expect.poll(() => page.locator(tid("inbox-row")).first().textContent()).toContain(pushed);
    // its card is the one in the conversation: the slot above does not repeat it
    expect(await page.locator(tid("current")).count()).toBe(0);
    // keys decide the head item, which is the one in the card
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("d");
    await expect.poll(async () => (await h.store.getTask(pushed))!.state.name).toBe("Done");
    await page.locator(tid("chat-result"), { hasText: "完了済みにしました" }).waitFor();
    // and the flow goes on with the next item
    await page.locator(tid("current")).waitFor();
  });

  it("brings the card back when you undo", async () => {
    const page = await cutIn("配布の段取りの件を見せて");
    await card().locator(tid("go")).click();
    await page.locator(tid("chat-result")).waitFor();

    await page.keyboard.press("z");

    await card().filter({ hasText: pushed }).waitFor();
    expect(await page.locator(tid("chat-result")).count()).toBe(0);
  });
});

describe("clicking a task in the Inbox list", () => {
  const start = async () => {
    h = await open(async (store) => (s = await seed(store)));
    await h.page.locator(tid("current")).waitFor();
    return h.page;
  };
  const right = () => h.page.getByRole("complementary", { name: "タスク" });

  it("puts the decision card of a waiting one into the chat, the list staying as it is", async () => {
    const page = await start();

    await page.locator(tid("inbox-row"), { hasText: s.review }).click();

    await card().filter({ hasText: s.review }).waitFor();
    await card().getByText("担当者リストの更新版です。").waitFor();
    expect(await page.locator(tid("detail")).count()).toBe(0);
    expect(await right().locator(tid("inbox-row")).count()).toBe(4);
  });

  const kbds = (c: ReturnType<typeof card>) => c.locator("kbd").count();
  const head = () => h.page.locator(tid("current"));
  const state = async (ref: string) => (await h.store.getTask(ref))!.state.name;

  /** Picks the review, which is not the head of the flow. */
  async function pickReview() {
    const page = await start();
    expect(await head().textContent()).not.toContain(s.review);
    await page.locator(tid("inbox-row"), { hasText: s.review }).click();
    await card().filter({ hasText: s.review }).waitFor();
    return page;
  }

  it("gives the picked card the keys and their hints, the head of the flow having none meanwhile", async () => {
    const page = await pickReview();

    await expect.poll(() => kbds(card())).toBeGreaterThan(0);
    await head().waitFor();
    expect(await kbds(head())).toBe(0);
    const headRef = await head().locator(tid("ref")).textContent();

    await page.keyboard.press("d");

    await expect.poll(() => state(s.review)).toBe("Done");
    // only the picked one was decided, and the keys are back on the head
    await expect.poll(() => kbds(head())).toBeGreaterThan(0);
    expect(await head().locator(tid("ref")).textContent()).toBe(headRef);
  });

  it("approves the picked card with ⌘↵ while the list row still has the focus", async () => {
    const page = await pickReview();
    await expect.poll(() => kbds(card())).toBeGreaterThan(0);

    await page.keyboard.press("ControlOrMeta+Enter");

    await expect.poll(() => state(s.review)).not.toBe("In Review");
  });

  it("hands the keys back to the head with 「次の判断に戻る」", async () => {
    const page = await pickReview();

    await page.getByRole("button", { name: /^次の判断に戻る/ }).click();

    await expect.poll(() => kbds(head())).toBeGreaterThan(0);
    expect(await kbds(card())).toBe(0);
  });

  it("puts a short summary of a task that waits on nothing: state, who has it, the last of its history", async () => {
    const page = await start();
    await page.locator(tid("current")).getByRole("button", { name: "棄却" }).click();
    const working = page.locator(tid("task-row"), { hasText: "導入事例集" });
    await working.click();

    const summary = page.locator(`${tid("chat")} ${tid("chat-summary")}`);
    await summary.waitFor();
    const text = await summary.textContent();
    expect(text).toContain("In Progress");
    expect(text).toContain("claude-code");
    await expect.poll(() => summary.locator(tid("history-line")).count()).toBe(3);
    expect(await page.locator(tid("detail")).count()).toBe(0);
    // clicked again: still one, at the end of the conversation
    await working.click();
    await expect.poll(() => summary.count()).toBe(1);
  });

  it("opens the whole history in the board's peek", async () => {
    const page = await start();

    await page.locator(tid("current")).getByRole("button", { name: "経緯を開く" }).click();

    await expect.poll(() => page.locator(tid("detail")).locator(tid("history-line")).count()).toBeGreaterThan(0);
  });
});
