// A proposal task's definition is fixed: the comment goes with the approval, so the main button must not say 修正.
import { afterAll, afterEach, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const current = () => h.page.locator(tid("current"));

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

it("says 進める with a comment typed, and the click approves the proposal", async () => {
  h = await open(async (store) => {
    const org = await store.createOrg({ key: "EX", name: "Example" });
    await store.createTask(org.id, { title: "proposal", definition: { outcome: "o", acceptance: ["a"], deliverableForm: "f" }, labels: ["rule-proposal"] });
  });
  await current().waitFor();
  await current().locator("textarea").fill("leave out number 2");
  expect(await current().locator(tid("go")).innerText()).toContain("進める");

  await current().locator(tid("go")).click();

  await expect.poll(async () => (await h.store.listTasks((await h.store.getOrg("EX"))!.id))[0]!.state.name).toBe("Todo");
});
