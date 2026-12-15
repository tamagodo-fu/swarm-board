// A review left waiting more than 72 h is stock: its card asks only whether to go on or to stop.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const current = () => h.page.locator('[data-testid="current"]');

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("a review waiting more than 72 h", () => {
  it("offers 進める and 止める, and 止める archives it", async () => {
    let behind = 73 * 3600_000;
    h = await open(
      async (s) => {
        const org = await s.createOrg({ key: "EX", name: "Example" });
        const t = await s.createTask(org.id, { title: "古い納品", definition: { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" }, attachments: [{ url: "https://example.com/a", title: "a" }], state: "Todo" });
        await s.claimTask(t.id, { agent: "claude-code" });
        await s.submitForReview(t.id, "claude-code", { output: { body: "できました" } });
        behind = 0;
      },
      { now: () => new Date(Date.now() - behind) },
    );
    await current().waitFor();

    expect(await current().innerText()).toContain("72 時間");
    expect(await current().getByRole("button", { name: /^進める/ }).count()).toBe(1);
    expect(await current().getByRole("button", { name: /^(棄却|完了済み|後回し|アーカイブ)/ }).count()).toBe(0);

    await current().getByRole("button", { name: /^止める/ }).click();
    await expect.poll(async () => (await h.store.getTask("EX-1"))!.state.name).toBe("Canceled");
  });
});
