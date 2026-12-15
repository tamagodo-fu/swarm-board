// The Inbox chat with the Chief of Staff: what you send shows at once, the wait is visible, and the answer lands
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

async function sendToChiefOfStaff(text: string) {
  h = await open(async (store) => (s = await seed(store)));
  const page = h.page;
  await page.locator(tid("current")).waitFor();
  const box = page.getByRole("textbox", { name: "メッセージ" });
  await box.fill(text);
  await box.press("Meta+Enter");
  return page;
}
/** Elements in the conversation pane, in document order, by test id. */
const order = (ids: string[]) =>
  h.page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => e.getAttribute("data-testid")), ids.map(tid).join(","));

describe("Inbox chat with the Chief of Staff", () => {
  it("asks with 「自動」 (a quick answer first) unless you pick a model", async () => {
    h = await open(async (store) => (s = await seed(store)));
    const page = h.page;
    await page.locator(tid("current")).waitFor();
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/messages") && r.method() === "POST");
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("EX-1 は?");
    await box.press("Meta+Enter");
    expect(JSON.parse((await sent).postData() ?? "{}").model).toBe("自動");
  });

  it("breaks the line on Enter and says so in the placeholder; only Cmd+Enter sends", async () => {
    h = await open(async (store) => (s = await seed(store)));
    const page = h.page;
    await page.locator(tid("current")).waitFor();
    const box = page.getByRole("textbox", { name: "メッセージ" });
    expect(await box.getAttribute("placeholder")).toContain("Enter で改行");
    await box.fill("一行目");
    await box.press("Enter");
    await box.pressSequentially("二行目");
    expect(await box.inputValue()).toBe("一行目\n二行目");
    expect(await h.store.listOrgMessages(s.orgId)).toEqual([]);
  });

  it("shows what you sent as a bubble right away, with no snackbar, and that the Chief of Staff is looking it up", async () => {
    const page = await sendToChiefOfStaff("Chief of Staff、EX-1 の状況を教えて");

    await page.locator(tid("you-line"), { hasText: "Chief of Staff、EX-1 の状況を教えて" }).waitFor();
    await page.locator(tid("chief-of-staff-waiting")).waitFor();
    expect(await page.getByText("Chief of Staff に送りました").count()).toBe(0);
    // the exchange sits under the current item, next to the compose box
    expect(await order(["current", "you-line", "chief-of-staff-waiting"])).toEqual(["current", "you-line", "chief-of-staff-waiting"]);
  });

  it("replaces the wait with the Chief of Staff's reply bubble, its task as a link", async () => {
    const page = await sendToChiefOfStaff("EX-1 どうなってる?");
    await page.locator(tid("chief-of-staff-waiting")).waitFor();
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);

    await h.store.addOrgMessage(s.orgId, { author: "chief-of-staff", body: "定義の下書きを待っています", refs: [s.def2] });

    const reply = page.locator(tid("chief-of-staff-line"), { hasText: "定義の下書きを待っています" });
    await reply.waitFor();
    await expect.poll(() => page.locator(tid("chief-of-staff-waiting")).count()).toBe(0);
    expect(await reply.locator(tid("task-ref"), { hasText: s.def2 }).count()).toBe(1);
    expect(await order(["current", "you-line", "chief-of-staff-line"])).toEqual(["current", "you-line", "chief-of-staff-line"]);
  });

  it("tells a report of a ledger change apart from the Chief of Staff's reply to you", async () => {
    const page = await sendToChiefOfStaff("EX-1 どうなってる?");
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);
    await h.store.addOrgMessage(s.orgId, { author: "chief-of-staff", body: "EX-1 は定義の承認待ちです" });
    await h.store.addOrgMessage(s.orgId, { author: "chief-of-staff", body: `${s.review} がレビュー待ちで届きました`, refs: [s.review] });

    await page.locator(tid("report-line"), { hasText: "レビュー待ちで届きました" }).waitFor();
    expect(await page.locator(tid("chief-of-staff-line"), { hasText: "EX-1 は定義の承認待ちです" }).count()).toBe(1);
    expect(await page.locator(tid("chief-of-staff-line"), { hasText: "レビュー待ちで届きました" }).count()).toBe(0);
  });

  it("says so when the Chief of Staff has not answered in 5 minutes", async () => {
    h = await open(async (store) => (s = await seed(store)));
    const page = h.page;
    await page.locator(tid("current")).waitFor();
    // the clock first: the page sets its 5-minute timer when the line is sent, and only a timer set after install moves
    await page.clock.install();
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("EX-1 どうなってる?");
    await box.press("Meta+Enter");
    await page.locator(tid("chief-of-staff-waiting")).waitFor();

    await page.clock.fastForward("05:30");

    await page.locator(tid("chief-of-staff-failed")).waitFor();
    expect(await page.locator(tid("chief-of-staff-waiting")).count()).toBe(0);
    expect(await page.locator(tid("you-line"), { hasText: "EX-1 どうなってる?" }).count()).toBe(1);
  });

  it("keeps a failed message available to retry and clears the box after it is saved", async () => {
    h = await open(async (store) => (s = await seed(store)));
    const page = h.page;
    await page.locator(tid("current")).waitFor();
    await page.route("**/api/messages", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal", message: "boom" }) }));
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("届かない一言");
    await box.press("Meta+Enter");

    await page.locator(tid("send-failed")).waitFor();
    expect(await page.locator(tid("you-line"), { hasText: "届かない一言" }).count()).toBe(1);
    expect(await page.locator(tid("chief-of-staff-waiting")).count()).toBe(0);
    // the browser logs the refused request itself
    h.errors.splice(0, h.errors.length, ...h.errors.filter((e) => !e.includes("500")));
    expect(await box.inputValue()).toBe("届かない一言");

    await page.unroute("**/api/messages");
    await box.press("Meta+Enter");
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).map((line) => line.body)).toEqual(["届かない一言"]);
    await expect.poll(() => box.inputValue()).toBe("");
  });
});
