// The one-at-a-time flow goes on after you pick a task yourself: the next item comes to the end of the
// conversation, and you can call it back from the screen or by asking the Chief of Staff.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
const tid = (id: string) => `[data-testid="${id}"]`;

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

async function start() {
  h = await open(async (store) => (s = await seed(store)));
  await h.page.locator(tid("current")).waitFor();
  return h.page;
}
/** Elements in the conversation pane, in document order, by test id. */
const order = (...ids: string[]) =>
  h.page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => e.getAttribute("data-testid")), ids.map(tid).join(","));
/** A waiting task that is not the one the flow shows. */
async function otherWaiting(): Promise<string> {
  const shown = await h.page.locator(`${tid("current")} ${tid("ref")}`).textContent();
  return [s.review, s.ask, s.def1].find((id) => !shown!.startsWith(`${id} `))!;
}
const pickWorking = async () => {
  await h.page.locator(tid("current")).getByRole("button", { name: "棄却" }).click();
  await h.page.locator(tid("task-row"), { hasText: "導入事例集" }).click();
  await h.page.locator(tid("chat-summary")).waitFor();
};

describe("the one-at-a-time flow after you pick a task yourself", () => {
  it("keeps a message while the current decision refreshes and drops it when the task or decision changes", async () => {
    const page = await start();
    const current = page.locator(tid("current"));
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("この判断についての指示");
    await page.reload();
    await current.waitFor();
    expect(await box.inputValue()).toBe("この判断についての指示");

    const picked = await otherWaiting();
    await page.locator(tid("inbox-row"), { hasText: picked }).click();
    const card = page.locator(tid("chat-card"), { hasText: picked });
    await card.waitFor();
    expect(await box.inputValue()).toBe("");

    await box.fill("選んだタスクへの指示");
    await card.getByRole("button", { name: "完了済み" }).click();
    await page.locator(tid("chat-result")).waitFor();
    await expect.poll(() => box.inputValue()).toBe("");
  });

  it("brings the next item under the result once you decide the one you picked", async () => {
    const page = await start();
    const picked = await otherWaiting();
    await page.locator(tid("inbox-row"), { hasText: picked }).click();
    const card = page.locator(tid("chat-card")).filter({ hasText: picked });

    await card.getByRole("button", { name: "完了済み" }).click();

    await page.locator(tid("chat-result")).waitFor();
    await expect.poll(async () => (await order("chat-result", "current")).at(-1)).toBe("current");
  });

  it("offers the way back after a pick with nothing to decide", async () => {
    const page = await start();
    await pickWorking();

    await page.getByRole("button", { name: /次の判断に戻る/ }).click();

    await expect.poll(() => order("chat-summary", "current")).toEqual(["chat-summary", "current"]);
    expect(await page.getByRole("button", { name: /次の判断に戻る/ }).count()).toBe(0);
  });

  it("comes back when you ask the Chief of Staff to resume it", async () => {
    const page = await start();
    await pickWorking();
    const box = page.getByRole("textbox", { name: "メッセージ" });

    await box.fill("ガンガン聞いてくるやつを再開して");
    await box.press("ControlOrMeta+Enter");

    await expect.poll(() => order("chat-summary", "current", "you-line")).toEqual(["chat-summary", "current", "you-line"]);
  });

  it("puts a weekly report you pick under what you were looking at", async () => {
    const page = await start();
    await h.store.draftInitiativeUpdate(s.orgId, "example-company/KR1-1", { health: "onTrack", body: "今週は 2 件が完了しました。" }, { kind: "agent", name: "chief-of-staff" });
    const row = page.locator(tid("report-row"));
    await row.waitFor();
    const picked = await otherWaiting();
    await page.locator(tid("inbox-row"), { hasText: picked }).click();
    await page.locator(tid("chat-card")).getByRole("button", { name: "完了済み" }).click();
    await page.locator(tid("chat-result")).waitFor();
    await pickWorking();

    await row.click();

    await expect.poll(() => order("chat-summary", "report")).toEqual(["chat-summary", "report"]);

    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("この下書きは何?");
    await box.press("ControlOrMeta+Enter");
    await page.locator(tid("chief-of-staff-waiting")).waitFor();
    await page.locator(tid("report")).locator(tid("draft-approve")).click();

    await expect.poll(() => order("you-line", "current")).toEqual(["you-line", "current"]);
  });
});
