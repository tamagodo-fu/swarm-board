// The search box: ⌘F goes to it, it finds tasks by words, and a hit opens on the board.
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const box = () => h.page.locator(`input${tid("search")}`);

async function seed(store: Store) {
  const org = await store.createOrg({ key: "EX", name: "Example" });
  await store.createTask(org.id, { title: "Alpha release notes", state: "Todo" });
  await store.createTask(org.id, { title: "Beta", description: "mentions the zebra crossing", state: "Backlog" });
}

beforeEach(async () => {
  h = await open(seed);
  await h.page.goto(`${h.server.url}/ex/inbox`);
  await box().waitFor();
});
afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("search", () => {
  it("is in the top bar on every view, and ⌘F puts the cursor in it", async () => {
    for (const view of ["inbox", "board", "pulse"]) {
      await h.page.goto(`${h.server.url}/ex/${view}`);
      await box().waitFor();
    }
    await h.page.locator("body").click();
    await h.page.keyboard.press("Meta+f");

    expect(await box().evaluate((el) => el === document.activeElement)).toBe(true);
  });

  it("lists matches as you type, and a hit opens that task on the board", async () => {
    await box().fill("zebra");
    const hits = h.page.locator(tid("search-hit"));
    await hits.first().waitFor();

    expect(await hits.count()).toBe(1);
    expect(await hits.first().innerText()).toContain("Beta");

    await hits.first().click();

    await h.page.locator(tid("detail")).waitFor();
    expect(new URL(h.page.url()).pathname).toBe("/ex/board");
    expect(new URL(h.page.url()).search).toBe("?task=EX-2");
  });

  it("says so when nothing matches", async () => {
    await box().fill("nonexistentword");

    await h.page.locator(tid("search-none")).waitFor();
  });
});
