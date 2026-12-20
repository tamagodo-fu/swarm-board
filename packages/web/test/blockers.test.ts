// Predecessors in the task's detail: added and taken off there, shown on the waiting card, and waited for from On Hold.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("a task's predecessor", () => {
  it("is added in the detail, shown on the card, waited for from On Hold, and taken off", async () => {
    let task = "";
    h = await open(async (store) => {
      const org = await store.createOrg({ key: "EX", name: "Example" });
      await store.createTask(org.id, { title: "会場を決める", state: "Backlog" });
      task = (await store.createTask(org.id, { title: "案内を書く", state: "Backlog" })).identifier;
    });
    const page = h.page;
    await page.locator(tid("nav-board")).click();
    const card = page.locator(`${tid("card")}[data-key="${task}"]`);
    await card.click();
    const detail = page.locator(tid("detail"));
    await detail.getByRole("button", { name: /^先行を追加/ }).click();
    await page.getByRole("option", { name: /会場を決める/ }).click();

    await expect.poll(async () => (await h.store.getTask(task))!.blockedBy).toEqual(["EX-1"]);
    await expect.poll(() => card.textContent()).toContain("EX-1 待ち");

    await detail.getByRole("checkbox", { name: "終わったら Todo に戻す" }).click();
    await expect.poll(async () => (await h.store.getTask(task))!.resumeAfter).toBe(true);

    await detail.getByRole("button", { name: "EX-1 を先行から外す" }).click();
    await expect.poll(async () => (await h.store.getTask(task))!.blockedBy).toEqual([]);
    expect((await h.store.getTask(task))!.resumeAfter).toBe(false);
  });
});
