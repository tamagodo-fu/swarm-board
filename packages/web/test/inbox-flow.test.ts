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
  it("keeps what you are typing, its files and the cursor when the card on screen is replaced", async () => {
    const page = await start();
    const box = page.getByRole("textbox", { name: "メッセージ" });
    const shown = (await page.locator(`${tid("current")} ${tid("ref")}`).textContent())!.split(" ")[0]!;
    await page.locator(tid("chat-file-input")).setInputFiles({ name: "memo.txt", mimeType: "text/plain", buffer: Buffer.from("memo") });
    await box.fill("書きかけの指示");

    // answered somewhere else (Slack, a pane): another card takes the head of the flow
    await h.store.move((await h.store.getTask(shown))!.id, "Done");
    await expect.poll(() => page.locator(`${tid("current")} ${tid("ref")}`).textContent()).not.toContain(`${shown} `);

    expect(await box.inputValue()).toBe("書きかけの指示");
    expect(await box.evaluate((e) => e === document.activeElement)).toBe(true);
    expect(await page.locator(tid("chat-chip")).count()).toBe(1);
  });

  it("keeps what you are typing when a question arrives while nothing waited on you", async () => {
    let working = "";
    h = await open(async (store) => {
      const org = await store.createOrg({ key: "EX", name: "Example" });
      const t = await store.createTask(org.id, { title: "調べもの", state: "Todo" });
      await store.claimTask(t.id, { agent: "claude-code" });
      working = t.id;
    });
    const page = h.page;
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await page.locator(tid("task-row")).waitFor();
    await box.fill("書きかけの指示");

    await h.store.openAsk(working, { agent: "claude-code", kind: "question", payload: { question: "どちらにしますか?", options: [{ label: "A" }] } });
    await page.locator(tid("current")).waitFor();

    expect(await box.inputValue()).toBe("書きかけの指示");
    expect(await box.evaluate((e) => e === document.activeElement)).toBe(true);
  });

  it("keeps an unsent message across a reload, a pick, a decision and another view", async () => {
    const page = await start();
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("あとで送る指示");
    await page.reload();
    await page.locator(tid("current")).waitFor();
    expect(await box.inputValue()).toBe("あとで送る指示");

    const picked = await otherWaiting();
    await page.locator(tid("inbox-row"), { hasText: picked }).click();
    const card = page.locator(tid("chat-card"), { hasText: picked });
    await card.getByRole("button", { name: "完了済み" }).click();
    await page.locator(tid("chat-result")).waitFor();
    expect(await box.inputValue()).toBe("あとで送る指示");

    await page.locator(tid("current")).getByRole("button", { name: "経緯を開く" }).click();
    await page.locator(tid("detail")).waitFor();
    await page.goBack();
    await expect.poll(() => box.inputValue()).toBe("あとで送る指示");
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
