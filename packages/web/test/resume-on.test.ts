// An On Hold task's day to go back to Todo: set and cleared in the task's detail, shown on its board card.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("the day an On Hold task goes back to Todo", () => {
  it("is set and cleared in the detail, and shown on the card", async () => {
    let task = "";
    h = await open(async (store) => {
      const org = await store.createOrg({ key: "EX", name: "Example" });
      const t = await store.createTask(org.id, { title: "登壇の概要を決める", state: "Backlog" });
      task = t.identifier;
    });
    const page = h.page;
    await page.locator(tid("nav-board")).click();
    const card = page.locator(`${tid("card")}[data-key="${task}"]`);
    await card.click();
    const field = page.locator(tid("detail")).getByRole("combobox", { name: "Todo に戻す日" });
    await field.fill("2099-01-05");
    await field.press("Enter");

    await expect.poll(async () => (await h.store.getTask(task))!.resumeOn).toBe("2099-01-05");
    await expect.poll(() => card.textContent()).toContain("01/05 に Todo");

    await field.fill("");
    await field.press("Enter");
    await expect.poll(async () => (await h.store.getTask(task))!.resumeOn).toBeNull();
  });
});
