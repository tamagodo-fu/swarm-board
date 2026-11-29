// The Inbox chat with the secretary: what you send shows at once, the wait is visible, and the answer lands
// next to the compose box (not behind the current item's card).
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

async function sendToSecretary(text: string) {
  h = await open(async (store) => (s = await seed(store)));
  const page = h.page;
  await page.locator(tid("current")).waitFor();
  const box = page.getByRole("textbox", { name: "メッセージ" });
  await box.fill(text);
  await box.press("Enter");
  return page;
}
/** Elements in the conversation pane, in document order, by test id. */
const order = (ids: string[]) =>
  h.page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => e.getAttribute("data-testid")), ids.map(tid).join(","));

describe("Inbox chat with the secretary", () => {
  it("shows what you sent as a bubble right away, with no snackbar, and that the secretary is looking it up", async () => {
    const page = await sendToSecretary("Chief of Staff、EX-1 の状況を教えて");

    await page.locator(tid("you-line"), { hasText: "Chief of Staff、EX-1 の状況を教えて" }).waitFor();
    await page.locator(tid("sec-waiting")).waitFor();
    expect(await page.getByText("Chief of Staff に送りました").count()).toBe(0);
    // the exchange sits under the current item, next to the compose box
    expect(await order(["current", "you-line", "sec-waiting"])).toEqual(["current", "you-line", "sec-waiting"]);
  });

  it("replaces the wait with the secretary's reply bubble, its task as a link", async () => {
    const page = await sendToSecretary("EX-1 どうなってる?");
    await page.locator(tid("sec-waiting")).waitFor();
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);

    await h.store.addOrgMessage(s.orgId, { author: "secretary", body: "定義の下書きを待っています", refs: [s.def2] });

    const reply = page.locator(tid("sec-line"), { hasText: "定義の下書きを待っています" });
    await reply.waitFor();
    await expect.poll(() => page.locator(tid("sec-waiting")).count()).toBe(0);
    expect(await reply.locator(tid("task-ref"), { hasText: s.def2 }).count()).toBe(1);
    expect(await order(["current", "you-line", "sec-line"])).toEqual(["current", "you-line", "sec-line"]);
  });

  it("tells a report of a ledger change apart from the secretary's reply to you", async () => {
    const page = await sendToSecretary("EX-1 どうなってる?");
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);
    await h.store.addOrgMessage(s.orgId, { author: "secretary", body: "EX-1 は定義の承認待ちです" });
    await h.store.addOrgMessage(s.orgId, { author: "secretary", body: `${s.review} がレビュー待ちで届きました`, refs: [s.review] });

    await page.locator(tid("report-line"), { hasText: "レビュー待ちで届きました" }).waitFor();
    expect(await page.locator(tid("sec-line"), { hasText: "EX-1 は定義の承認待ちです" }).count()).toBe(1);
    expect(await page.locator(tid("sec-line"), { hasText: "レビュー待ちで届きました" }).count()).toBe(0);
  });

  it("says so when the secretary has not answered in 5 minutes", async () => {
    const page = await sendToSecretary("EX-1 どうなってる?");
    await page.locator(tid("sec-waiting")).waitFor();

    await page.clock.install();
    await page.clock.fastForward("05:30");

    await page.locator(tid("sec-failed")).waitFor();
    expect(await page.locator(tid("sec-waiting")).count()).toBe(0);
    expect(await page.locator(tid("you-line"), { hasText: "EX-1 どうなってる?" }).count()).toBe(1);
  });

  it("says so when the line could not be sent", async () => {
    h = await open(async (store) => (s = await seed(store)));
    const page = h.page;
    await page.locator(tid("current")).waitFor();
    await page.route("**/api/messages", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal", message: "boom" }) }));
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("届かない一言");
    await box.press("Enter");

    await page.locator(tid("send-failed")).waitFor();
    expect(await page.locator(tid("you-line"), { hasText: "届かない一言" }).count()).toBe(1);
    expect(await page.locator(tid("sec-waiting")).count()).toBe(0);
    // the browser logs the refused request itself
    h.errors.splice(0, h.errors.length, ...h.errors.filter((e) => !e.includes("500")));
  });
});
