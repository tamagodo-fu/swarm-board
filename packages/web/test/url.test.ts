// Each view has its own URL: it can be opened, bookmarked and shared, and the browser's back and forward move
// between views.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
const start = async () => {
  h = await open(async (store) => (s = await seed(store)));
  return h.page;
};
const tid = (id: string) => `[data-testid="${id}"]`;
const card = (key: string) => h.page.locator(`${tid("card")}[data-key="${key}"]`);
const go = (v: "board" | "initiatives" | "pulse" | "queue") => h.page.locator(tid(`nav-${v}`)).click();
const path = () => {
  const u = new URL(h.page.url());
  return u.pathname + u.search;
};

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("the URL follows the screen", () => {
  it("names the org and the view, and the task open on the board", async () => {
    const page = await start();
    await expect.poll(path).toBe("/ex/inbox");

    await go("board");
    await expect.poll(path).toBe("/ex/board");
    await card(s.def1).click();
    await page.locator(tid("detail")).waitFor();
    await expect.poll(path).toBe(`/ex/board?task=${s.def1}`);

    await go("initiatives");
    await expect.poll(path).toBe("/ex/initiatives");
    await go("pulse");
    await expect.poll(path).toBe("/ex/pulse");
  });

  it("goes back to the last view with the browser's back, and forward again", async () => {
    const page = await start();
    await expect.poll(path).toBe("/ex/inbox");
    await go("board");
    await expect.poll(path).toBe("/ex/board");

    await page.goBack();
    await expect.poll(path).toBe("/ex/inbox");
    await expect.poll(() => page.locator(tid("current")).count()).toBe(1);

    await page.goForward();
    await expect.poll(path).toBe("/ex/board");
    await card(s.def1).waitFor();
  });
});

describe("the screen follows the URL it is opened at", () => {
  it("opens the board with the task's panel open", async () => {
    const page = await start();
    await page.goto(`${h.server.url}/ex/board?task=${s.def1.toLowerCase()}`);

    await expect.poll(() => page.locator(tid("detail")).textContent()).toContain(s.def1);
    await expect.poll(path).toBe(`/ex/board?task=${s.def1}`);
  });

  it("opens an initiative's page, its key's slashes kept in the path", async () => {
    const page = await start();
    await page.goto(`${h.server.url}/ex/initiatives/example-company/KR1-1`);

    await expect.poll(() => page.locator(tid("initiative-page")).textContent()).toContain("主要な流れのうち3つ以上で目標値");
  });

  it("opens the other org's view", async () => {
    const page = await start();
    await page.goto(`${h.server.url}/per/board`);

    await expect.poll(() => page.getByText("Personal").count()).toBeGreaterThan(0);
    await expect.poll(path).toBe("/per/board");
  });

  it("falls back to the Inbox of the first org for a URL it does not know", async () => {
    const page = await start();
    await page.goto(`${h.server.url}/nowhere/at-all`);

    await expect.poll(path).toBe("/ex/inbox");
    await expect.poll(() => page.locator(tid("current")).count()).toBe(1);
  });
});
