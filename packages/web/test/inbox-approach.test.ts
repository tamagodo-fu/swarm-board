// The Inbox says how a task is worked (its `kind=…` or `chore:…` label) on the row and on the card.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed } from "./seed.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("how a task is worked, in the Inbox", () => {
  it("is on its row and on its card, and a task without such a label has none", async () => {
    h = await open(async (store) => {
      const s = await seed(store);
      const draft = { definition: { outcome: "骨子がある", acceptance: ["出典がある"], deliverableForm: "Markdown 1 枚" } };
      // long enough to be cut on the row
      await store.createTask(s.orgId, { title: "合宿で何をゴールにするかと、そのために何を事前に作るかを決める",labels: ["kind=explore", "system-feedback"], priority: 1, ...draft });
      await store.createTask(s.orgId, { title: "共有の依頼に応える", labels: ["chore:share"], priority: 1, ...draft });
    });
    const page = h.page;
    const row = (title: string) => page.locator(tid("inbox-row"), { hasText: title });
    for (const [title, name] of [["合宿で何をゴールにするか", "explore"], ["共有の依頼に応える", "chore:share"]] as const) {
      await row(title).waitFor();
      expect(await row(title).locator(tid("approach")).allTextContents()).toEqual([name]);
      // read at a glance: the name is never cut to "e…"
      expect(await row(title).locator(tid("approach")).evaluate((e) => [e, ...e.querySelectorAll("*")].every((n) => n.clientWidth === 0 || n.scrollWidth <= n.clientWidth))).toBe(true);
      await row(title).click();
      const card = page.locator(`${tid("current")}, ${tid("chat-card")}`, { hasText: title }).last();
      await card.waitFor();
      expect(await card.locator(tid("approach")).allTextContents()).toEqual([name]);
    }
    expect(await row("グループ名の 64 文字制限").locator(tid("approach")).count()).toBe(0);
  });
});
